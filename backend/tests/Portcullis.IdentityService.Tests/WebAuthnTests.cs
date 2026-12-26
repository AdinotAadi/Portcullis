using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;
using Portcullis.IdentityService.Infrastructure.Sessions;

namespace Portcullis.IdentityService.Tests;

public sealed class WebAuthnTests
{
    private sealed class InMemoryChallengeStore(TimeProvider time) : IWebAuthnChallengeStore
    {
        private readonly ConcurrentDictionary<string, WebAuthnChallenge> _store = new();

        public Task<WebAuthnChallenge> IssueAsync(Guid tenantId, string purpose, string rpId, Guid? userId, CancellationToken ct)
        {
            var id = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(16));
            var challenge = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
            var record = new WebAuthnChallenge(id, challenge, rpId, userId, time.GetUtcNow().AddMinutes(5));
            _store[RedisWebAuthnChallengeStore.BuildRedisKey(tenantId, purpose, id)] = record;
            return Task.FromResult(record);
        }

        public Task<WebAuthnChallenge?> ConsumeAsync(Guid tenantId, string purpose, string challengeId, CancellationToken ct)
        {
            var key = RedisWebAuthnChallengeStore.BuildRedisKey(tenantId, purpose, challengeId);
            if (!_store.TryRemove(key, out var record) || time.GetUtcNow() >= record.ExpiresAtUtc)
            {
                return Task.FromResult<WebAuthnChallenge?>(null);
            }
            return Task.FromResult<WebAuthnChallenge?>(record);
        }
    }

    private sealed class InMemorySessionStore : ISessionStore
    {
        public Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct) =>
            Task.FromResult(new SessionRecord("sid-1", tenantId, userId, mfaVerified, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow.AddHours(8)));

        public Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct) => Task.FromResult<SessionRecord?>(null);
        public Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct) => Task.CompletedTask;
        public Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct) => Task.CompletedTask;
    }

    private static IdentityDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new IdentityDbContext(options);
    }

    private static string BuildAuthData(string rpId, uint signCount)
    {
        var data = new byte[37];
        SHA256.HashData(Encoding.UTF8.GetBytes(rpId)).CopyTo(data, 0);
        data[32] = 0x01; // User Present
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(33, 4), signCount);
        return WebEncoders.Base64UrlEncode(data);
    }

    private static string BuildClientData(string type, string challenge, string origin)
    {
        var json = JsonSerializer.Serialize(new { type, challenge, origin });
        return WebEncoders.Base64UrlEncode(Encoding.UTF8.GetBytes(json));
    }

    [Fact]
    public async Task RegisterAndAssertPasskey_ValidSignature_CreatesMfaVerifiedSessionAndBlocksClonedKey()
    {
        await using var db = CreateDb();
        var regService = new UserRegistrationService(db, new Argon2idPasswordHasher());
        var user = await regService.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        var challenges = new InMemoryChallengeStore(TimeProvider.System);
        var webAuthn = new WebAuthnService(db, challenges, new EcdsaWebAuthnSignatureVerifier(), new InMemorySessionStore());

        var tenantId = Guid.NewGuid();
        const string rpId = "acme.localhost";
        const string origin = "https://acme.localhost:8080";
        const string credId = "cred-123";

        using var keyPair = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var spkiBase64 = Convert.ToBase64String(keyPair.ExportSubjectPublicKeyInfo());

        // 1. Register Passkey
        var regChallenge = await webAuthn.BeginRegistrationAsync(tenantId, user.Id, rpId, CancellationToken.None);
        await webAuthn.CompleteRegistrationAsync(
            tenantId,
            user.Id,
            new WebAuthnRegistrationRequest(
                regChallenge.ChallengeId,
                credId,
                spkiBase64,
                BuildClientData("webauthn.create", regChallenge.ChallengeBase64Url, origin),
                BuildAuthData(rpId, signCount: 1),
                origin,
                "MacBook Touch ID"),
            CancellationToken.None);

        // 2. Assert Passkey (signCount = 2 > 1)
        var authChallenge = await webAuthn.BeginAssertionAsync(tenantId, rpId, CancellationToken.None);
        var authDataB64 = BuildAuthData(rpId, signCount: 2);
        var clientDataB64 = BuildClientData("webauthn.get", authChallenge.ChallengeBase64Url, origin);

        var authBytes = WebEncoders.Base64UrlDecode(authDataB64);
        var clientHash = SHA256.HashData(WebEncoders.Base64UrlDecode(clientDataB64));
        var payload = new byte[authBytes.Length + clientHash.Length];
        authBytes.CopyTo(payload, 0);
        clientHash.CopyTo(payload, authBytes.Length);
        var sigB64 = WebEncoders.Base64UrlEncode(keyPair.SignData(payload, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence));

        var session = await webAuthn.CompleteAssertionAsync(
            tenantId,
            new WebAuthnAssertionRequest(authChallenge.ChallengeId, credId, clientDataB64, authDataB64, sigB64, origin),
            CancellationToken.None);

        Assert.True(session.MfaVerified);
        Assert.Equal(user.Id, session.UserId);

        // 3. Replaying same challenge must fail
        await Assert.ThrowsAsync<InvalidWebAuthnChallengeException>(() =>
            webAuthn.CompleteAssertionAsync(
                tenantId,
                new WebAuthnAssertionRequest(authChallenge.ChallengeId, credId, clientDataB64, authDataB64, sigB64, origin),
                CancellationToken.None));

        // 4. Regression in signCount (2 <= 2) must trigger ClonedAuthenticatorException
        var cloneChallenge = await webAuthn.BeginAssertionAsync(tenantId, rpId, CancellationToken.None);
        var cloneClientB64 = BuildClientData("webauthn.get", cloneChallenge.ChallengeBase64Url, origin);
        var cloneHash = SHA256.HashData(WebEncoders.Base64UrlDecode(cloneClientB64));
        var clonePayload = new byte[authBytes.Length + cloneHash.Length];
        authBytes.CopyTo(clonePayload, 0);
        cloneHash.CopyTo(clonePayload, authBytes.Length);
        var cloneSigB64 = WebEncoders.Base64UrlEncode(keyPair.SignData(clonePayload, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence));

        await Assert.ThrowsAsync<ClonedAuthenticatorException>(() =>
            webAuthn.CompleteAssertionAsync(
                tenantId,
                new WebAuthnAssertionRequest(cloneChallenge.ChallengeId, credId, cloneClientB64, authDataB64, cloneSigB64, origin),
                CancellationToken.None));
    }
}
