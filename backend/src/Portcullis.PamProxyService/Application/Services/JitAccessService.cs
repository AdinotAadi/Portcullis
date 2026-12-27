using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Domain.Entities;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Application.Services;

/// <summary>
/// Manages Just-in-Time (JIT) access requests, four-eyes approvals, break-glass elevation, and auto-expiry.
/// </summary>
public sealed class JitAccessService(PamDbContext db, IJitAuditEmitter auditEmitter)
{
    public const int MaxStandardDurationMinutes = 480;
    public const int MaxBreakGlassDurationMinutes = 30;

    public async Task<JitRequestResponse> SubmitRequestAsync(
        SubmitJitRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(request.TargetResource))
        {
            throw new InvalidJitStateException("Target resource is required.");
        }

        if (string.IsNullOrWhiteSpace(request.Justification))
        {
            throw new InvalidJitStateException("Justification is required.");
        }

        if (request.RequestedDurationMinutes is < 1 or > MaxStandardDurationMinutes)
        {
            throw new InvalidJitStateException(
                $"Requested duration must be between 1 and {MaxStandardDurationMinutes} minutes.");
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        var entity = new JitAccessRequestEntity
        {
            Id = Guid.NewGuid(),
            RequesterId = request.RequesterId,
            TargetType = request.TargetType,
            TargetResource = request.TargetResource.Trim(),
            VaultSecretId = request.VaultSecretId,
            Justification = request.Justification.Trim(),
            Status = JitRequestStatus.Pending,
            RequestedDurationMinutes = request.RequestedDurationMinutes,
            IsBreakGlass = false,
            CreatedAtUtc = now
        };

        db.JitAccessRequests.Add(entity);
        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent("JIT_REQUESTED", entity.Id, entity.RequesterId, "INFO", entity.TargetResource, now),
            ct);

        return Map(entity);
    }

    public async Task<JitRequestResponse> ApproveRequestAsync(
        Guid requestId,
        Guid approverId,
        CancellationToken ct = default)
    {
        JitAccessRequestEntity entity = await db.JitAccessRequests
            .FirstOrDefaultAsync(x => x.Id == requestId, ct)
            ?? throw new JitRequestNotFoundException(requestId);

        if (entity.Status != JitRequestStatus.Pending)
        {
            throw new InvalidJitStateException($"Cannot approve request in '{entity.Status}' status.");
        }

        if (entity.RequesterId == approverId)
        {
            throw new SelfApprovalNotAllowedException(approverId);
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        entity.Status = JitRequestStatus.Approved;
        entity.ApproverId = approverId;
        entity.ApprovedAtUtc = now;
        entity.ExpiresAtUtc = now.AddMinutes(entity.RequestedDurationMinutes);

        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent("JIT_APPROVED", entity.Id, approverId, "INFO", $"ExpiresAt={entity.ExpiresAtUtc:O}", now),
            ct);

        return Map(entity);
    }

    public async Task<JitRequestResponse> DenyRequestAsync(
        Guid requestId,
        Guid approverId,
        CancellationToken ct = default)
    {
        JitAccessRequestEntity entity = await db.JitAccessRequests
            .FirstOrDefaultAsync(x => x.Id == requestId, ct)
            ?? throw new JitRequestNotFoundException(requestId);

        if (entity.Status != JitRequestStatus.Pending)
        {
            throw new InvalidJitStateException($"Cannot deny request in '{entity.Status}' status.");
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        entity.Status = JitRequestStatus.Denied;
        entity.ApproverId = approverId;

        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent("JIT_DENIED", entity.Id, approverId, "INFO", entity.TargetResource, now),
            ct);

        return Map(entity);
    }

    public async Task<JitRequestResponse> InvokeBreakGlassAsync(
        BreakGlassRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(request.TargetResource))
        {
            throw new InvalidJitStateException("Target resource is required.");
        }

        if (string.IsNullOrWhiteSpace(request.IncidentJustification))
        {
            throw new InvalidJitStateException("Incident justification is required for Break-Glass.");
        }

        if (request.DurationMinutes is < 1 or > MaxBreakGlassDurationMinutes)
        {
            throw new InvalidJitStateException(
                $"Break-Glass duration must be between 1 and {MaxBreakGlassDurationMinutes} minutes.");
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        var entity = new JitAccessRequestEntity
        {
            Id = Guid.NewGuid(),
            RequesterId = request.ResponderId,
            TargetType = request.TargetType,
            TargetResource = request.TargetResource.Trim(),
            VaultSecretId = request.VaultSecretId,
            Justification = request.IncidentJustification.Trim(),
            Status = JitRequestStatus.Approved,
            RequestedDurationMinutes = request.DurationMinutes,
            IsBreakGlass = true,
            ApproverId = request.ResponderId,
            ApprovedAtUtc = now,
            ExpiresAtUtc = now.AddMinutes(request.DurationMinutes),
            CreatedAtUtc = now
        };

        db.JitAccessRequests.Add(entity);
        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent(
                "BREAK_GLASS_INVOKED",
                entity.Id,
                request.ResponderId,
                "CRITICAL",
                $"{entity.TargetResource}: {entity.Justification}",
                now),
            ct);

        return Map(entity);
    }

    public async Task<JitRequestResponse> RevokeRequestAsync(
        Guid requestId,
        Guid actorId,
        CancellationToken ct = default)
    {
        JitAccessRequestEntity entity = await db.JitAccessRequests
            .FirstOrDefaultAsync(x => x.Id == requestId, ct)
            ?? throw new JitRequestNotFoundException(requestId);

        if (entity.Status != JitRequestStatus.Approved)
        {
            throw new InvalidJitStateException($"Only approved requests can be revoked (current: '{entity.Status}').");
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        entity.Status = JitRequestStatus.Revoked;
        entity.RevokedAtUtc = now;

        await db.SaveChangesAsync(ct);

        await auditEmitter.EmitAsync(
            new JitAuditEvent("JIT_REVOKED", entity.Id, actorId, "WARN", entity.TargetResource, now),
            ct);

        return Map(entity);
    }

    public async Task<int> ExpireDueGrantsAsync(DateTimeOffset asOfUtc, CancellationToken ct = default)
    {
        List<JitAccessRequestEntity> due = await db.JitAccessRequests
            .Where(x => x.Status == JitRequestStatus.Approved && x.ExpiresAtUtc != null && x.ExpiresAtUtc <= asOfUtc)
            .ToListAsync(ct);

        if (due.Count == 0)
        {
            return 0;
        }

        foreach (JitAccessRequestEntity entity in due)
        {
            entity.Status = JitRequestStatus.Expired;
        }

        await db.SaveChangesAsync(ct);

        foreach (JitAccessRequestEntity entity in due)
        {
            await auditEmitter.EmitAsync(
                new JitAuditEvent("JIT_EXPIRED", entity.Id, entity.RequesterId, "INFO", entity.TargetResource, asOfUtc),
                ct);
        }

        return due.Count;
    }

    public async Task<bool> IsGrantActiveAsync(
        Guid requestId,
        Guid userId,
        DateTimeOffset asOfUtc,
        CancellationToken ct = default)
    {
        return await db.JitAccessRequests
            .AsNoTracking()
            .AnyAsync(
                x => x.Id == requestId
                     && x.RequesterId == userId
                     && x.Status == JitRequestStatus.Approved
                     && x.ExpiresAtUtc > asOfUtc,
                ct);
    }

    private static JitRequestResponse Map(JitAccessRequestEntity entity) =>
        new(
            entity.Id,
            entity.RequesterId,
            entity.TargetType,
            entity.TargetResource,
            entity.VaultSecretId,
            entity.Justification,
            entity.Status,
            entity.RequestedDurationMinutes,
            entity.IsBreakGlass,
            entity.ApproverId,
            entity.ApprovedAtUtc,
            entity.ExpiresAtUtc,
            entity.RevokedAtUtc,
            entity.CreatedAtUtc);
}
