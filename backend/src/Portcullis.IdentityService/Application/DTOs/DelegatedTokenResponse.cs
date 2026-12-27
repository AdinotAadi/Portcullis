namespace Portcullis.IdentityService.Application.DTOs;

/// <summary>
/// Issued RFC 8693 delegated token metadata carrying both sub (human) and act (workload/agent).
/// </summary>
public sealed record DelegatedTokenResponse(
    Guid GrantId,
    Guid SubjectUserId,
    Guid ActorWorkloadId,
    string ActorSpiffeId,
    IReadOnlyList<string> EffectiveScopes,
    bool HitlApproved,
    DateTimeOffset ExpiresAtUtc);
