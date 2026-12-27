using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Domain.Entities;

/// <summary>
/// Time-bound Just-in-Time (JIT) or emergency Break-Glass access grant in &lt;tenantId&gt;_portcullis_pam.
/// </summary>
public sealed class JitAccessRequestEntity
{
    public Guid Id { get; set; }
    public Guid RequesterId { get; set; }
    public PamTargetType TargetType { get; set; }
    public string TargetResource { get; set; } = string.Empty;
    public Guid VaultSecretId { get; set; }
    public string Justification { get; set; } = string.Empty;
    public JitRequestStatus Status { get; set; }
    public int RequestedDurationMinutes { get; set; }
    public bool IsBreakGlass { get; set; }
    public Guid? ApproverId { get; set; }
    public DateTimeOffset? ApprovedAtUtc { get; set; }
    public DateTimeOffset? ExpiresAtUtc { get; set; }
    public DateTimeOffset? RevokedAtUtc { get; set; }
    public DateTimeOffset CreatedAtUtc { get; set; }
}
