namespace Portcullis.IdentityService.Domain.Entities;

/// <summary>
/// RFC 8693 OAuth 2.0 Token Exchange delegation grant binding sub (human) and act (workload/agent).
/// </summary>
public sealed class DelegationGrantEntity
{
    public Guid Id { get; set; }
    public Guid SubjectUserId { get; set; }
    public Guid ActorWorkloadId { get; set; }
    public string ActorSpiffeId { get; set; } = string.Empty;
    public string EffectiveScopesCsv { get; set; } = string.Empty;
    public bool HitlApproved { get; set; }
    public DateTimeOffset ExpiresAtUtc { get; set; }
    public DateTimeOffset? RevokedAtUtc { get; set; }
    public DateTimeOffset CreatedAtUtc { get; set; }
}
