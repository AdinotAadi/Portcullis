using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using StackExchange.Redis;

namespace Portcullis.IdentityService.Services;

public sealed class SessionStoreUnavailableException(string message, Exception? inner = null) : Exception(message, inner);

public sealed record SessionRecord(
    string SessionId,
    Guid TenantId,
    Guid UserId,
    bool MfaVerified,
    DateTimeOffset CreatedAtUtc,
    DateTimeOffset MaxExpiresAtUtc);

public interface ISessionStore
{
    Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct);
    Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct);
    Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct);
    Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct);
}

public static class SessionPolicy
{
    public static readonly TimeSpan IdleTtl = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan MaxLifetime = TimeSpan.FromHours(8);
    public const string CookieName = "portcullis_sid";

    public static string BuildRedisKey(Guid tenantId, string sessionId) =>
        $"t:{tenantId:N}:sess:{sessionId}";

    public static CookieOptions BuildCookieOptions(DateTimeOffset maxExpiresAtUtc) => new()
    {
        HttpOnly = true,
        Secure = true,
        SameSite = SameSiteMode.Lax,
        Expires = maxExpiresAtUtc,
        Path = "/"
    };
}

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
