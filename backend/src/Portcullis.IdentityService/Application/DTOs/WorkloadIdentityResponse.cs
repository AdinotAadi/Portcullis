using Portcullis.IdentityService.Domain.Enums;

namespace Portcullis.IdentityService.Application.DTOs;

/// <summary>
/// Registered non-human workload identity metadata.
/// </summary>
public sealed record WorkloadIdentityResponse(
    Guid Id,
    string Name,
    WorkloadKind Kind,
    string SpiffeId,
    WorkloadCredentialType CredentialType,
    IReadOnlyList<string> ScopeCeiling,
    bool IsActive,
    DateTimeOffset CreatedAtUtc);
