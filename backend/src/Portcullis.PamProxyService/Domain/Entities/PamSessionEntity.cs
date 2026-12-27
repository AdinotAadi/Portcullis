using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Domain.Entities;

/// <summary>
/// Active or closed privileged proxy session in &lt;tenantId&gt;_portcullis_pam (table: pam_sessions).
/// </summary>
public sealed class PamSessionEntity
{
    public Guid Id { get; set; }
    public Guid JitRequestId { get; set; }
    public Guid UserId { get; set; }
    public PamTargetType TargetType { get; set; }
    public string TargetResource { get; set; } = string.Empty;
    public DateTimeOffset StartedAtUtc { get; set; }
    public DateTimeOffset? EndedAtUtc { get; set; }
    public string? TerminationReason { get; set; }
    public string? RecordingHashSha256 { get; set; }
}
