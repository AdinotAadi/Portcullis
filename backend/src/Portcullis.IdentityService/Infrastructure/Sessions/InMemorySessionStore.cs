using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.AspNetCore.WebUtilities;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Infrastructure.Sessions;

namespace Portcullis.IdentityService.Infrastructure.Sessions;

/// <summary>
/// In-memory session store fallback when Redis is not configured (e.g., unit tests or standalone runs).
/// </summary>
public sealed class InMemorySessionStore : ISessionStore
{
    private readonly ConcurrentDictionary<string, SessionRecord> _sessions = new();

    public Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var now = DateTimeOffset.UtcNow;
        var sessionId = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var record = new SessionRecord(sessionId, tenantId, userId, mfaVerified, now, now.Add(SessionPolicy.MaxLifetime));
        _sessions[SessionPolicy.BuildRedisKey(tenantId, sessionId)] = record;
        return Task.FromResult(record);
    }

    public Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        _sessions.TryGetValue(SessionPolicy.BuildRedisKey(tenantId, sessionId), out var record);
        return Task.FromResult(record);
    }

    public Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        string key = SessionPolicy.BuildRedisKey(tenantId, sessionId);
        if (_sessions.TryGetValue(key, out var existing))
        {
            _sessions[key] = existing with { MfaVerified = true };
        }

        return Task.CompletedTask;
    }

    public Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        _sessions.TryRemove(SessionPolicy.BuildRedisKey(tenantId, sessionId), out _);
        return Task.CompletedTask;
    }
}
