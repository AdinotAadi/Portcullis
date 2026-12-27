using Portcullis.AuditService.Domain.Enums;

namespace Portcullis.AuditService.Domain.Entities;

public sealed class AuditLogEntity
{
    public Guid Id { get; set; }
    public long SequenceNumber { get; set; }
    public DateTimeOffset OccurredAtUtc { get; set; }
    public string ActorId { get; set; } = string.Empty;
    public string? DelegatorId { get; set; }
    public string EventType { get; set; } = string.Empty;
    public string TargetResource { get; set; } = string.Empty;
    public AuditOutcome Outcome { get; set; }
    public string MetadataJson { get; set; } = "{}";
    public string PrevHash { get; set; } = string.Empty;
    public string EntryHash { get; set; } = string.Empty;
}
