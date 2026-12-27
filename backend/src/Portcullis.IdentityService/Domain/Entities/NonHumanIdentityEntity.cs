using Portcullis.IdentityService.Domain.Enums;

namespace Portcullis.IdentityService.Domain.Entities;

/// <summary>
/// Non-human workload or AI agent identity in &lt;tenantId&gt;_portcullis_identity (table: non_human_identities).
/// </summary>
public sealed class NonHumanIdentityEntity
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public WorkloadKind Kind { get; set; }
    public string SpiffeId { get; set; } = string.Empty;
    public WorkloadCredentialType CredentialType { get; set; }
    public string ScopeCeilingCsv { get; set; } = string.Empty;
    public bool IsActive { get; set; }
    public DateTimeOffset CreatedAtUtc { get; set; }
}
