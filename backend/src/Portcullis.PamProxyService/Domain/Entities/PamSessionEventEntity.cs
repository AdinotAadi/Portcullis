using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Domain.Entities;

/// <summary>
/// Sequenced tamper-evident event recorded during a privileged proxy session (table: pam_session_events).
/// </summary>
public sealed class PamSessionEventEntity
{
    public Guid Id { get; set; }
    public Guid SessionId { get; set; }
    public long SequenceNumber { get; set; }
    public DateTimeOffset TimestampUtc { get; set; }
    public PamSessionEventType EventType { get; set; }
    public string PayloadText { get; set; } = string.Empty;
}
