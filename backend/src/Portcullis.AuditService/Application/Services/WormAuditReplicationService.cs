using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Interfaces;
using Portcullis.AuditService.Domain.Entities;
using Portcullis.AuditService.Infrastructure.Persistence;

namespace Portcullis.AuditService.Application.Services;

/// <summary>
/// Replicates hash-chained audit logs to an external WORM sink and detects DB truncation or history rewrites.
/// </summary>
public sealed class WormAuditReplicationService(AuditDbContext db, IWormAuditSink wormSink)
{
    public async Task<WormCheckpointEntity?> ReplicatePendingAsync(CancellationToken ct = default)
    {
        long lastReplicated = await db.WormCheckpoints
            .AsNoTracking()
            .Select(c => (long?)c.LastReplicatedSequence)
            .MaxAsync(ct) ?? 0L;

        List<AuditLogEntity> pending = await db.AuditLogs
            .AsNoTracking()
            .Where(a => a.SequenceNumber > lastReplicated)
            .OrderBy(a => a.SequenceNumber)
            .ToListAsync(ct);

        if (pending.Count == 0)
        {
            return null;
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        AuditLogEntity first = pending[0];
        AuditLogEntity last = pending[^1];

        var batch = new WormBatchRecord(
            first.SequenceNumber,
            last.SequenceNumber,
            last.EntryHash,
            pending.Count,
            now);

        string objectKey = await wormSink.AppendImmutableBatchAsync(batch, pending, ct);

        var checkpoint = new WormCheckpointEntity
        {
            Id = Guid.NewGuid(),
            LastReplicatedSequence = last.SequenceNumber,
            LastReplicatedEntryHash = last.EntryHash,
            SinkObjectKey = objectKey,
            ReplicatedAtUtc = now
        };

        db.WormCheckpoints.Add(checkpoint);
        await db.SaveChangesAsync(ct);
        return checkpoint;
    }

    public async Task<WormIntegrityReport> VerifyAgainstWormAsync(CancellationToken ct = default)
    {
        IReadOnlyList<WormBatchRecord> batches = await wormSink.ListBatchesAsync(ct);
        long localMax = await db.AuditLogs
            .AsNoTracking()
            .Select(a => (long?)a.SequenceNumber)
            .MaxAsync(ct) ?? 0L;

        long maxWormSeq = batches.Count == 0 ? 0L : batches.Max(b => b.ToSequence);

        foreach (WormBatchRecord batch in batches)
        {
            AuditLogEntity? localTerminal = await db.AuditLogs
                .AsNoTracking()
                .FirstOrDefaultAsync(a => a.SequenceNumber == batch.ToSequence, ct);

            if (localTerminal is null)
            {
                return new WormIntegrityReport(
                    false,
                    $"Local audit log missing WORM-anchored sequence {batch.ToSequence} (possible DB truncation).",
                    maxWormSeq,
                    localMax);
            }

            if (!string.Equals(localTerminal.EntryHash, batch.TerminalEntryHash, StringComparison.Ordinal))
            {
                return new WormIntegrityReport(
                    false,
                    $"Hash mismatch at sequence {batch.ToSequence}: local DB history was rewritten.",
                    maxWormSeq,
                    localMax);
            }
        }

        return new WormIntegrityReport(true, null, maxWormSeq, localMax);
    }
}
