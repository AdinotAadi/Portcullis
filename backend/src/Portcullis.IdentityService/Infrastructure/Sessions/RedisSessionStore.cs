using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Exceptions;
using StackExchange.Redis;

namespace Portcullis.IdentityService.Infrastructure.Sessions;

public sealed class RedisSessionStore(IConnectionMultiplexer redis, TimeProvider? timeProvider = null) : ISessionStore
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct)
    {
        var now = _time.GetUtcNow();
        var sessionId = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var record = new SessionRecord(sessionId, tenantId, userId, mfaVerified, now, now.Add(SessionPolicy.MaxLifetime));

        try
        {
            var db = redis.GetDatabase();
            var key = SessionPolicy.BuildRedisKey(tenantId, sessionId);
            await db.StringSetAsync(key, JsonSerializer.Serialize(record), SessionPolicy.IdleTtl);
            return record;
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            throw new SessionStoreUnavailableException("Session store is unavailable.", ex);
        }
    }

    public async Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            return null;
        }

        try
        {
            var db = redis.GetDatabase();
            var key = SessionPolicy.BuildRedisKey(tenantId, sessionId);
            var raw = await db.StringGetAsync(key);
            if (!raw.HasValue)
            {
                return null;
            }

            var record = JsonSerializer.Deserialize<SessionRecord>(raw.ToString());
            if (record is null || _time.GetUtcNow() >= record.MaxExpiresAtUtc)
            {
                await db.KeyDeleteAsync(key);
                return null;
            }

            var remainingLifetime = record.MaxExpiresAtUtc - _time.GetUtcNow();
            var slidingTtl = remainingLifetime < SessionPolicy.IdleTtl ? remainingLifetime : SessionPolicy.IdleTtl;
            await db.KeyExpireAsync(key, slidingTtl);
            return record;
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            throw new SessionStoreUnavailableException("Session store is unavailable.", ex);
        }
    }

    public async Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct)
    {
        var existing = await GetAsync(tenantId, sessionId, ct)
            ?? throw new UnauthorizedAccessException("Session is invalid or expired.");

        try
        {
            var updated = existing with { MfaVerified = true };
            var remainingLifetime = updated.MaxExpiresAtUtc - _time.GetUtcNow();
            var slidingTtl = remainingLifetime < SessionPolicy.IdleTtl ? remainingLifetime : SessionPolicy.IdleTtl;

            var db = redis.GetDatabase();
            await db.StringSetAsync(
                SessionPolicy.BuildRedisKey(tenantId, sessionId),
                JsonSerializer.Serialize(updated),
                slidingTtl);
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            throw new SessionStoreUnavailableException("Session store is unavailable.", ex);
        }
    }

    public async Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            return;
        }

        try
        {
            var db = redis.GetDatabase();
            await db.KeyDeleteAsync(SessionPolicy.BuildRedisKey(tenantId, sessionId));
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            throw new SessionStoreUnavailableException("Session store is unavailable.", ex);
        }
    }
}
