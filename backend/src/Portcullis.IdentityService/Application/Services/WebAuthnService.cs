using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Entities;
using Portcullis.IdentityService.Domain.Enums;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;

namespace Portcullis.IdentityService.Application.Services;

public sealed class WebAuthnService(
    IdentityDbContext db,
    IWebAuthnChallengeStore challengeStore,
    IWebAuthnSignatureVerifier verifier,
    ISessionStore sessionStore,
    TimeProvider? timeProvider = null)
{
    private const string RegistrationPurpose = "reg";
    private const string AssertionPurpose = "auth";
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public Task<WebAuthnChallenge> BeginRegistrationAsync(Guid tenantId, Guid userId, string rpId, CancellationToken ct) =>
        challengeStore.IssueAsync(tenantId, RegistrationPurpose, rpId, userId, ct);

    public async Task<WebAuthnCredentialEntity> CompleteRegistrationAsync(
        Guid tenantId,
        Guid userId,
        WebAuthnRegistrationRequest request,
        CancellationToken ct)
    {
        var challenge = await challengeStore.ConsumeAsync(tenantId, RegistrationPurpose, request.ChallengeId, ct)
            ?? throw new InvalidWebAuthnChallengeException("Registration challenge is missing, expired, or already used.");

        if (challenge.UserId != userId)
        {
            throw new InvalidWebAuthnChallengeException("Challenge does not belong to the requesting user.");
        }

        verifier.ValidateClientData(
            request.ClientDataJsonBase64Url,
            "webauthn.create",
            challenge.ChallengeBase64Url,
            request.ExpectedOrigin);

        var signCount = verifier.ExtractAndValidateAuthenticatorData(request.AuthenticatorDataBase64Url, challenge.RpId);

        var entity = new WebAuthnCredentialEntity
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            CredentialId = request.CredentialId,
            PublicKeySpkiBase64 = request.PublicKeySpkiBase64,
            SignCount = signCount,
            RpId = challenge.RpId,
            DeviceName = string.IsNullOrWhiteSpace(request.DeviceName) ? "Passkey" : request.DeviceName.Trim(),
            CreatedAtUtc = _time.GetUtcNow()
        };

        db.WebAuthnCredentials.Add(entity);
        await db.SaveChangesAsync(ct);
        return entity;
    }

    public Task<WebAuthnChallenge> BeginAssertionAsync(Guid tenantId, string rpId, CancellationToken ct) =>
        challengeStore.IssueAsync(tenantId, AssertionPurpose, rpId, userId: null, ct);

    public async Task<SessionRecord> CompleteAssertionAsync(
        Guid tenantId,
        WebAuthnAssertionRequest request,
        CancellationToken ct)
    {
        var challenge = await challengeStore.ConsumeAsync(tenantId, AssertionPurpose, request.ChallengeId, ct)
            ?? throw new InvalidWebAuthnChallengeException("Authentication challenge is missing, expired, or already used.");

        verifier.ValidateClientData(
            request.ClientDataJsonBase64Url,
            "webauthn.get",
            challenge.ChallengeBase64Url,
            request.ExpectedOrigin);

        var newSignCount = verifier.ExtractAndValidateAuthenticatorData(request.AuthenticatorDataBase64Url, challenge.RpId);

        var credential = await db.WebAuthnCredentials
            .FirstOrDefaultAsync(c => c.CredentialId == request.CredentialId && c.RpId == challenge.RpId, ct)
            ?? throw new InvalidCredentialsException();

        var userActive = await db.Users
            .AsNoTracking()
            .AnyAsync(u => u.Id == credential.UserId && u.Status == UserStatus.Active, ct);

        if (!userActive)
        {
            throw new InvalidCredentialsException();
        }

        if (!verifier.VerifyAssertionSignature(
                credential.PublicKeySpkiBase64,
                request.AuthenticatorDataBase64Url,
                request.ClientDataJsonBase64Url,
                request.SignatureBase64Url))
        {
            throw new InvalidCredentialsException();
        }

        if ((credential.SignCount > 0 || newSignCount > 0) && newSignCount <= credential.SignCount)
        {
            throw new ClonedAuthenticatorException(credential.CredentialId);
        }

        credential.SignCount = newSignCount;
        await db.SaveChangesAsync(ct);

        return await sessionStore.CreateAsync(tenantId, credential.UserId, mfaVerified: true, ct);
    }
}
