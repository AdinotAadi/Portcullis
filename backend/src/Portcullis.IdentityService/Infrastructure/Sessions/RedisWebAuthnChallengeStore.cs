using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Exceptions;
using StackExchange.Redis;

namespace Portcullis.IdentityService.Infrastructure.Sessions;

public sealed class RedisWebAuthnChallengeStore(IConnectionMultiplexer redis, TimeProvider? timeProvider = null)
    : IWebAuthnChallengeStore
{
    private static readonly TimeSpan ChallengeTtl = TimeSpan.FromMinutes(5);
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public static string BuildRedisKey(Guid tenantId, string purpose, string challengeId) =>
        $"t:{tenantId:N}:webauthn:{purpose}:{challengeId}";

    public async Task<WebAuthnChallenge> IssueAsync(
        Guid tenantId,
        string purpose,
        string rpId,
        Guid? userId,
        CancellationToken ct)
    {
        var now = _time.GetUtcNow();
        var challengeId = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(16));
        var challengeBytes = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var record = new WebAuthnChallenge(challengeId, challengeBytes, rpId, userId, now.Add(ChallengeTtl));

        try
        {
            var db = redis.GetDatabase();
            await db.StringSetAsync(BuildRedisKey(tenantId, purpose, challengeId), JsonSerializer.Serialize(record), ChallengeTtl);
            return record;
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            throw new SessionStoreUnavailableException("Challenge store is unavailable.", ex);
        }
    }

    public async Task<WebAuthnChallenge?> ConsumeAsync(Guid tenantId, string purpose, string challengeId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(challengeId))
        {
            return null;
        }

        try
        {
            var db = redis.GetDatabase();
            var key = BuildRedisKey(tenantId, purpose, challengeId);
            var raw = await db.StringGetDeleteAsync(key);
            if (!raw.HasValue)
            {
                return null;
            }

            var record = JsonSerializer.Deserialize<WebAuthnChallenge>(raw.ToString());
            if (record is null || _time.GetUtcNow() >= record.ExpiresAtUtc)
            {
                return null;
            }

            return record;
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            throw new SessionStoreUnavailableException("Challenge store is unavailable.", ex);
        }
    }
}
