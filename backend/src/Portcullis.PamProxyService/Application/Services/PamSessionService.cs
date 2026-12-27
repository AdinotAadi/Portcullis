using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Domain.Entities;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Application.Services;

/// <summary>
/// Orchestrates credential-injecting PAM sessions, live expiry termination, and SHA-256-sealed recordings.
/// </summary>
public sealed class PamSessionService(
    PamDbContext db,
    IVaultSecretReader vaultReader,
    IEnumerable<ITargetProxyAdapter> adapters,
    IJitAuditEmitter auditEmitter)
{
    private readonly Dictionary<PamTargetType, ITargetProxyAdapter> _adapters =
        adapters.ToDictionary(a => a.TargetType);

    public async Task<PamSessionResponse> OpenSessionAsync(
        OpenSessionRequest request,
        DateTimeOffset? nowOverride = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        DateTimeOffset now = nowOverride ?? DateTimeOffset.UtcNow;

        JitAccessRequestEntity? jit = await db.JitAccessRequests
            .AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == request.JitRequestId, ct);

        if (jit is null
            || jit.RequesterId != request.UserId
            || jit.Status != JitRequestStatus.Approved
            || jit.ExpiresAtUtc is null
            || jit.ExpiresAtUtc <= now)
        {
            throw new JitGrantInactiveException(request.JitRequestId);
        }

        if (!_adapters.TryGetValue(jit.TargetType, out ITargetProxyAdapter? adapter))
        {
            throw new InvalidOperationException($"No proxy adapter registered for target '{jit.TargetType}'.");
        }

        string credential = await vaultReader.GetSecretAsync(request.TenantId, jit.VaultSecretId, ct);
        await adapter.OpenUpstreamConnectionAsync(jit.TargetResource, credential, ct);

        var session = new PamSessionEntity
        {
            Id = Guid.NewGuid(),
            JitRequestId = jit.Id,
            UserId = request.UserId,
            TargetType = jit.TargetType,
            TargetResource = jit.TargetResource,
            StartedAtUtc = now
        };

        db.PamSessions.Add(session);
        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent("PAM_SESSION_OPENED", session.Id, request.UserId, "INFO", jit.TargetResource, now),
            ct);

        return Map(session);
    }

    public async Task<PamSessionEventResponse> RecordEventAsync(
        Guid sessionId,
        RecordSessionEventRequest request,
        DateTimeOffset? nowOverride = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        DateTimeOffset now = nowOverride ?? DateTimeOffset.UtcNow;

        PamSessionEntity session = await db.PamSessions
            .FirstOrDefaultAsync(x => x.Id == sessionId, ct)
            ?? throw new PamSessionNotFoundException(sessionId);

        if (session.EndedAtUtc is not null)
        {
            throw new PamSessionClosedException(sessionId);
        }

        JitAccessRequestEntity? jit = await db.JitAccessRequests
            .AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == session.JitRequestId, ct);

        if (jit is null || jit.Status != JitRequestStatus.Approved || jit.ExpiresAtUtc <= now)
        {
            string reason = jit?.Status == JitRequestStatus.Revoked ? "AdminRevoked" : "JitExpired";
            await SealSessionAsync(session, reason, now, ct);
            throw new JitGrantInactiveException(session.JitRequestId);
        }

        long maxSequence = await db.PamSessionEvents
            .AsNoTracking()
            .Where(e => e.SessionId == sessionId)
            .Select(e => (long?)e.SequenceNumber)
            .MaxAsync(ct) ?? 0L;

        var evt = new PamSessionEventEntity
        {
            Id = Guid.NewGuid(),
            SessionId = sessionId,
            SequenceNumber = maxSequence + 1,
            TimestampUtc = now,
            EventType = request.EventType,
            PayloadText = request.PayloadText
        };

        db.PamSessionEvents.Add(evt);
        await db.SaveChangesAsync(ct);

        return new PamSessionEventResponse(
            evt.Id,
            evt.SessionId,
            evt.SequenceNumber,
            evt.TimestampUtc,
            evt.EventType,
            evt.PayloadText);
    }

    public async Task<PamSessionResponse> CloseSessionAsync(
        Guid sessionId,
        string terminationReason = "UserClosed",
        DateTimeOffset? nowOverride = null,
        CancellationToken ct = default)
    {
        DateTimeOffset now = nowOverride ?? DateTimeOffset.UtcNow;
        PamSessionEntity session = await db.PamSessions
            .FirstOrDefaultAsync(x => x.Id == sessionId, ct)
            ?? throw new PamSessionNotFoundException(sessionId);

        if (session.EndedAtUtc is not null)
        {
            return Map(session);
        }

        await SealSessionAsync(session, terminationReason, now, ct);
        return Map(session);
    }

    public async Task<int> TerminateExpiredSessionsAsync(DateTimeOffset asOfUtc, CancellationToken ct = default)
    {
        List<PamSessionEntity> openSessions = await db.PamSessions
            .Where(s => s.EndedAtUtc == null)
            .ToListAsync(ct);

        if (openSessions.Count == 0)
        {
            return 0;
        }

        List<Guid> jitIds = openSessions.Select(s => s.JitRequestId).Distinct().ToList();
        Dictionary<Guid, JitAccessRequestEntity> grants = await db.JitAccessRequests
            .AsNoTracking()
            .Where(j => jitIds.Contains(j.Id))
            .ToDictionaryAsync(j => j.Id, ct);

        int terminated = 0;
        foreach (PamSessionEntity session in openSessions)
        {
            if (!grants.TryGetValue(session.JitRequestId, out JitAccessRequestEntity? jit)
                || jit.Status != JitRequestStatus.Approved
                || jit.ExpiresAtUtc <= asOfUtc)
            {
                string reason = jit?.Status == JitRequestStatus.Revoked ? "AdminRevoked" : "JitExpired";
                await SealSessionAsync(session, reason, asOfUtc, ct);
                terminated++;
            }
        }

        return terminated;
    }

    public async Task<bool> VerifyRecordingIntegrityAsync(Guid sessionId, CancellationToken ct = default)
    {
        PamSessionEntity session = await db.PamSessions
            .AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == sessionId, ct)
            ?? throw new PamSessionNotFoundException(sessionId);

        if (string.IsNullOrEmpty(session.RecordingHashSha256))
        {
            return false;
        }

        string recomputed = await ComputeRecordingHashAsync(sessionId, ct);
        return string.Equals(session.RecordingHashSha256, recomputed, StringComparison.OrdinalIgnoreCase);
    }

    private async Task SealSessionAsync(
        PamSessionEntity session,
        string terminationReason,
        DateTimeOffset endedAtUtc,
        CancellationToken ct)
    {
        session.EndedAtUtc = endedAtUtc;
        session.TerminationReason = terminationReason;
        session.RecordingHashSha256 = await ComputeRecordingHashAsync(session.Id, ct);

        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent(
                "PAM_SESSION_CLOSED",
                session.Id,
                session.UserId,
                terminationReason == "UserClosed" ? "INFO" : "WARN",
                $"Reason={terminationReason};Hash={session.RecordingHashSha256}",
                endedAtUtc),
            ct);
    }

    private async Task<string> ComputeRecordingHashAsync(Guid sessionId, CancellationToken ct)
    {
        List<PamSessionEventEntity> events = await db.PamSessionEvents
            .AsNoTracking()
            .Where(e => e.SessionId == sessionId)
            .OrderBy(e => e.SequenceNumber)
            .ToListAsync(ct);

        var sb = new StringBuilder();
        foreach (PamSessionEventEntity evt in events)
        {
            sb.Append(evt.SequenceNumber)
              .Append('|')
              .Append(evt.TimestampUtc.ToUnixTimeMilliseconds())
              .Append('|')
              .Append(evt.EventType)
              .Append('|')
              .Append(evt.PayloadText)
              .Append('\n');
        }

        byte[] hash = SHA256.HashData(Encoding.UTF8.GetBytes(sb.ToString()));
        return Convert.ToHexStringLower(hash);
    }

    private static PamSessionResponse Map(PamSessionEntity s) =>
        new(
            s.Id,
            s.JitRequestId,
            s.UserId,
            s.TargetType,
            s.TargetResource,
            s.StartedAtUtc,
            s.EndedAtUtc,
            s.TerminationReason,
            s.RecordingHashSha256);
}
