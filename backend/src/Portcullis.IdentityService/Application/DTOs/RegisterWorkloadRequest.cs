using Portcullis.IdentityService.Domain.Enums;

namespace Portcullis.IdentityService.Application.DTOs;

/// <summary>
/// Request to register a non-human workload or AI agent with a SPIFFE ID and scope ceiling.
/// </summary>
public sealed record RegisterWorkloadRequest(
    string TenantSlug,
    string Name,
    WorkloadKind Kind,
    WorkloadCredentialType CredentialType,
    IReadOnlyList<string> ScopeCeiling);
