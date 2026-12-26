using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Interfaces;
using Portcullis.AuditService.Domain.Entities;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Security;

namespace Portcullis.AuditService.Application.Services;

public sealed class AuditLogService(
    AuditDbContext db,
    IAuditHashCalculator hashCalculator,
    TimeProvider? timeProvider = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<AuditLogEntity> AppendAsync(AuditEventRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.ActorId))
        {
            throw new ArgumentException("ActorId is required.", nameof(request));
        }

        if (string.IsNullOrWhiteSpace(request.EventType))
        {
            throw new ArgumentException("EventType is required.", nameof(request));
        }

        var last = await db.AuditLogs
            .AsNoTracking()
            .OrderByDescending(e => e.SequenceNumber)
            .Select(e => new { e.SequenceNumber, e.EntryHash })
            .FirstOrDefaultAsync(ct);

        var nextSequence = (last?.SequenceNumber ?? 0) + 1;
        var prevHash = last?.EntryHash ?? Sha256AuditHashCalculator.GenesisPrevHash;

        var entry = new AuditLogEntity
        {
            Id = Guid.NewGuid(),
            SequenceNumber = nextSequence,
            OccurredAtUtc = _time.GetUtcNow(),
            ActorId = request.ActorId.Trim(),
            DelegatorId = string.IsNullOrWhiteSpace(request.DelegatorId) ? null : request.DelegatorId.Trim(),
            EventType = request.EventType.Trim(),
            TargetResource = request.TargetResource.Trim(),
            Outcome = request.Outcome,
            MetadataJson = string.IsNullOrWhiteSpace(request.MetadataJson) ? "{}" : request.MetadataJson,
            PrevHash = prevHash
        };

        entry.EntryHash = hashCalculator.ComputeEntryHash(entry);

        db.AuditLogs.Add(entry);
        await db.SaveChangesAsync(ct);
        return entry;
    }
}
