namespace Portcullis.AuditService.Domain.Entities;

/// <summary>
/// Tracks the latest hash-chained audit sequence replicated to the external immutable WORM sink.
/// </summary>
public sealed class WormCheckpointEntity
{
    public Guid Id { get; set; }
    public long LastReplicatedSequence { get; set; }
    public string LastReplicatedEntryHash { get; set; } = string.Empty;
    public string SinkObjectKey { get; set; } = string.Empty;
    public DateTimeOffset ReplicatedAtUtc { get; set; }
}
