using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Domain.Entities;

namespace Portcullis.AuditService.Application.Interfaces;

/// <summary>
/// Append-only Write-Once-Read-Many (WORM) external audit sink (e.g., S3 Object Lock).
/// </summary>
public interface IWormAuditSink
{
    Task<string> AppendImmutableBatchAsync(
        WormBatchRecord batch,
        IReadOnlyList<AuditLogEntity> entries,
        CancellationToken ct = default);

    Task<IReadOnlyList<WormBatchRecord>> ListBatchesAsync(CancellationToken ct = default);
}
