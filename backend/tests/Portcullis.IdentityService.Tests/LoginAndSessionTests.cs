using System.Collections.Concurrent;
using System.Security.Cryptography;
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

public sealed class LoginAndSessionTests
{
    private sealed class FakeTimeProvider(DateTimeOffset initial) : TimeProvider
    {
        public DateTimeOffset Current { get; set; } = initial;
        public override DateTimeOffset GetUtcNow() => Current;
    }

    private sealed class InMemorySessionStore(TimeProvider time, bool throwUnavailable = false) : ISessionStore
    {
        public ConcurrentDictionary<string, SessionRecord> Store { get; } = new();

        public Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct)
        {
            if (throwUnavailable)
            {
                throw new SessionStoreUnavailableException("Redis down");
            }

            var now = time.GetUtcNow();
            var sessionId = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
            var record = new SessionRecord(sessionId, tenantId, userId, mfaVerified, now, now.Add(SessionPolicy.MaxLifetime));
            Store[SessionPolicy.BuildRedisKey(tenantId, sessionId)] = record;
            return Task.FromResult(record);
        }

        public Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct)
        {
            if (throwUnavailable)
            {
                throw new SessionStoreUnavailableException("Redis down");
            }

            var key = SessionPolicy.BuildRedisKey(tenantId, sessionId);
            if (!Store.TryGetValue(key, out var record) || time.GetUtcNow() >= record.MaxExpiresAtUtc)
            {
                Store.TryRemove(key, out _);
                return Task.FromResult<SessionRecord?>(null);
            }

            return Task.FromResult<SessionRecord?>(record);
        }

        public Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct)
        {
            var key = SessionPolicy.BuildRedisKey(tenantId, sessionId);
            if (!Store.TryGetValue(key, out var existing))
            {
                throw new UnauthorizedAccessException("Session not found");
            }

            Store[key] = existing with { MfaVerified = true };
            return Task.CompletedTask;
        }

        public Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct)
        {
            Store.TryRemove(SessionPolicy.BuildRedisKey(tenantId, sessionId), out _);
            return Task.CompletedTask;
        }
    }

    private static IdentityDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new IdentityDbContext(options);
    }

    [Fact]
    public async Task LoginWithPassword_ValidCredentials_CreatesNamespacedOpaqueSession()
    {
        await using var db = CreateDb();
        var hasher = new Argon2idPasswordHasher();
        var reg = new UserRegistrationService(db, hasher);
        var user = await reg.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var sessions = new InMemorySessionStore(time);
        var login = new LoginService(db, hasher, sessions, time);
        var tenantId = Guid.NewGuid();

        var session = await login.LoginWithPasswordAsync(tenantId, "alice@acme.io", "correct horse battery staple", CancellationToken.None);

        Assert.Equal(tenantId, session.TenantId);
        Assert.Equal(user.Id, session.UserId);
        Assert.False(session.MfaVerified);
        Assert.True(sessions.Store.ContainsKey($"t:{tenantId:N}:sess:{session.SessionId}"));
    }

    [Fact]
    public async Task LoginWithPassword_FiveFailedAttempts_LocksAccountFor15Minutes()
    {
        await using var db = CreateDb();
        var hasher = new Argon2idPasswordHasher();
        var reg = new UserRegistrationService(db, hasher);
        await reg.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        var time = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero));
        var sessions = new InMemorySessionStore(time);
        var login = new LoginService(db, hasher, sessions, time);
        var tenantId = Guid.NewGuid();

        for (var i = 0; i < 4; i++)
        {
            await Assert.ThrowsAsync<InvalidCredentialsException>(() =>
                login.LoginWithPasswordAsync(tenantId, "alice@acme.io", "wrong passphrase", CancellationToken.None));
        }

        await Assert.ThrowsAsync<AccountLockedException>(() =>
            login.LoginWithPasswordAsync(tenantId, "alice@acme.io", "wrong passphrase", CancellationToken.None));

        // Even valid password is rejected while locked
        await Assert.ThrowsAsync<AccountLockedException>(() =>
            login.LoginWithPasswordAsync(tenantId, "alice@acme.io", "correct horse battery staple", CancellationToken.None));

        // Advance past 15-minute lockout
        time.Current = time.Current.AddMinutes(16);
        var session = await login.LoginWithPasswordAsync(tenantId, "alice@acme.io", "correct horse battery staple", CancellationToken.None);
        Assert.NotNull(session);
    }

    [Fact]
    public async Task LoginWithPassword_RedisUnavailable_FailsClosedWithSessionStoreUnavailable()
    {
        await using var db = CreateDb();
        var hasher = new Argon2idPasswordHasher();
        var reg = new UserRegistrationService(db, hasher);
        await reg.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var sessions = new InMemorySessionStore(time, throwUnavailable: true);
        var login = new LoginService(db, hasher, sessions, time);

        await Assert.ThrowsAsync<SessionStoreUnavailableException>(() =>
            login.LoginWithPasswordAsync(Guid.NewGuid(), "alice@acme.io", "correct horse battery staple", CancellationToken.None));
    }

    [Fact]
    public async Task SessionStore_PastMax8HourLifetime_ExpiresAndReturnsNull()
    {
        var time = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero));
        var sessions = new InMemorySessionStore(time);
        var tenantId = Guid.NewGuid();
        var session = await sessions.CreateAsync(tenantId, Guid.NewGuid(), mfaVerified: true, CancellationToken.None);

        time.Current = time.Current.AddHours(8).AddSeconds(1);

        var fetched = await sessions.GetAsync(tenantId, session.SessionId, CancellationToken.None);
        Assert.Null(fetched);
    }
}
