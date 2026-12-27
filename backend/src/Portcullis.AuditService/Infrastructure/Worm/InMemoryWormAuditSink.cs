using System.Collections.Concurrent;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Interfaces;
using Portcullis.AuditService.Domain.Entities;

namespace Portcullis.AuditService.Infrastructure.Worm;

/// <summary>
/// Append-only in-memory WORM sink simulating Object-Lock immutability for dev and break-tests.
/// </summary>
public sealed class InMemoryWormAuditSink : IWormAuditSink
{
    private readonly ConcurrentQueue<WormBatchRecord> _batches = new();

    public Task<string> AppendImmutableBatchAsync(
        WormBatchRecord batch,
        IReadOnlyList<AuditLogEntity> entries,
        CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        _batches.Enqueue(batch);
        return Task.FromResult($"worm://portcullis-audit/seq-{batch.FromSequence}-{batch.ToSequence}.json");
    }

    public Task<IReadOnlyList<WormBatchRecord>> ListBatchesAsync(CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        return Task.FromResult<IReadOnlyList<WormBatchRecord>>(_batches.ToArray());
    }
}
