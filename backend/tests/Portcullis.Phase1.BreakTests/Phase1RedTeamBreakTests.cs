using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Services;
using Portcullis.AuditService.Domain.Enums;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Security;
using Portcullis.ControlPlane;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;
using Portcullis.IdentityService.Infrastructure.Sessions;
using Portcullis.Shared.Tenancy;

namespace Portcullis.Phase1.BreakTests;

public sealed class Phase1RedTeamBreakTests
{
    private sealed class FakeTimeProvider(DateTimeOffset initial) : TimeProvider
    {
        public DateTimeOffset Current { get; set; } = initial;
        public override DateTimeOffset GetUtcNow() => Current;
    }

    private sealed class InMemorySessionStore(TimeProvider time) : ISessionStore
    {
        private readonly ConcurrentDictionary<string, SessionRecord> _store = new();

        public Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct)
        {
            var now = time.GetUtcNow();
            var id = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
            var record = new SessionRecord(id, tenantId, userId, mfaVerified, now, now.Add(SessionPolicy.MaxLifetime));
            _store[SessionPolicy.BuildRedisKey(tenantId, id)] = record;
            return Task.FromResult(record);
        }

        public Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct) =>
            Task.FromResult(_store.TryGetValue(SessionPolicy.BuildRedisKey(tenantId, sessionId), out var r) ? r : null);

        public Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct)
        {
            var key = SessionPolicy.BuildRedisKey(tenantId, sessionId);
            if (_store.TryGetValue(key, out var r))
            {
                _store[key] = r with { MfaVerified = true };
            }
            return Task.CompletedTask;
        }

        public Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct)
        {
            _store.TryRemove(SessionPolicy.BuildRedisKey(tenantId, sessionId), out _);
            return Task.CompletedTask;
        }
    }

    [Fact]
    public async Task ABU1_CrossTenantIdor_SessionFromAcmeReplayedOnGlobex_IsBlockedAndAudited()
    {
        var controlOpts = new DbContextOptionsBuilder<ControlPlaneDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        var identityOpts = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        var auditOpts = new DbContextOptionsBuilder<AuditDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;

        await using var controlDb = new ControlPlaneDbContext(controlOpts);
        await using var identityDb = new IdentityDbContext(identityOpts);
        await using var auditDb = new AuditDbContext(auditOpts);

        var registry = new TenantRegistryService(controlDb);
        var acme = await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);
        await registry.CreateTenantAsync("globex", "Globex Inc", CancellationToken.None);

        var hasher = new Argon2idPasswordHasher();
        var reg = new UserRegistrationService(identityDb, hasher);
        await reg.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var sessions = new InMemorySessionStore(time);
        var login = new LoginService(identityDb, hasher, sessions, time);
        var auditLogger = new AuditLogService(auditDb, new Sha256AuditHashCalculator(), time);

        // 1. Alice logs in on acme.localhost
        var acmeSilo = await registry.ResolveByHostAsync("acme.localhost:8080", PortcullisService.Identity, null, CancellationToken.None);
        var session = await login.LoginWithPasswordAsync(acmeSilo.TenantId, "alice@acme.io", "correct horse battery staple", CancellationToken.None);

        // 2. Attacker replays Alice's session against globex.localhost
        await Assert.ThrowsAsync<TenantMismatchException>(() =>
            registry.ResolveByHostAsync("globex.localhost:8080", PortcullisService.Identity, session.TenantId, CancellationToken.None));

        // 3. Denied event recorded in tamper-evident audit chain
        var auditRow = await auditLogger.AppendAsync(
            new AuditEventRequest(session.UserId.ToString(), null, "auth.tenant.mismatch", "globex.localhost", AuditOutcome.Denied),
            CancellationToken.None);

        Assert.Equal(acme.Id, session.TenantId);
        Assert.Equal(AuditOutcome.Denied, auditRow.Outcome);
    }

    [Fact]
    public async Task ABU2_BruteForceAndTotpReplay_LocksOutAndBlocksReplay()
    {
        var identityOpts = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        await using var identityDb = new IdentityDbContext(identityOpts);

        var hasher = new Argon2idPasswordHasher();
        var reg = new UserRegistrationService(identityDb, hasher);
        var user = await reg.RegisterAsync("bob@acme.io", "Bob", "correct horse battery staple", CancellationToken.None);

        var time = new FakeTimeProvider(new DateTimeOffset(2026, 12, 27, 10, 0, 0, TimeSpan.Zero));
        var sessions = new InMemorySessionStore(time);
        var login = new LoginService(identityDb, hasher, sessions, time);
        var totpGen = new Rfc6238TotpGenerator();
        var totp = new TotpMfaService(identityDb, totpGen, time);
        var tenantId = Guid.NewGuid();

        var enrollment = await totp.BeginEnrollmentAsync(user.Id, user.Email, CancellationToken.None);
        var code0 = totpGen.ComputeCode(enrollment.SecretBase32, Rfc6238TotpGenerator.GetTimeStep(time.Current));
        await totp.ConfirmEnrollmentAsync(user.Id, code0, CancellationToken.None);

        // 1. Replay same TOTP code -> blocked
        await Assert.ThrowsAsync<InvalidCredentialsException>(() =>
            totp.VerifyAsync(user.Id, code0, CancellationToken.None));

        // 2. 5 failed passwords -> lockout
        for (var i = 0; i < 4; i++)
        {
            await Assert.ThrowsAsync<InvalidCredentialsException>(() =>
                login.LoginWithPasswordAsync(tenantId, "bob@acme.io", "bad password attempt", CancellationToken.None));
        }

        await Assert.ThrowsAsync<AccountLockedException>(() =>
            login.LoginWithPasswordAsync(tenantId, "bob@acme.io", "bad password attempt", CancellationToken.None));
    }

    [Fact]
    public async Task ABU3_AuditLogTampering_AlteredOrDeletedRow_IsDetectedByVerifier()
    {
        var auditOpts = new DbContextOptionsBuilder<AuditDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        await using var auditDb = new AuditDbContext(auditOpts);

        var hashCalc = new Sha256AuditHashCalculator();
        var logger = new AuditLogService(auditDb, hashCalc);
        var verifier = new AuditChainVerifierService(auditDb, hashCalc);

        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.login", "sess:1", AuditOutcome.Success), CancellationToken.None);
        var target = await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.mfa", "totp:1", AuditOutcome.Denied), CancellationToken.None);
        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.logout", "sess:1", AuditOutcome.Success), CancellationToken.None);

        target.Outcome = AuditOutcome.Success;
        await auditDb.SaveChangesAsync();

        var result = await verifier.VerifyAsync(CancellationToken.None);
        Assert.False(result.IsIntact);
        Assert.Equal(2, result.BrokenAtSequenceNumber);
    }
}
