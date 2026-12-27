namespace Portcullis.IdentityService.Application.DTOs;

/// <summary>
/// RFC 8693 Token Exchange request delegating a subset of a human user's scopes to an AI agent or workload.
/// </summary>
public sealed record ExchangeDelegationTokenRequest(
    string TenantSlug,
    Guid SubjectUserId,
    IReadOnlyList<string> SubjectScopes,
    Guid ActorWorkloadId,
    IReadOnlyList<string> RequestedScopes,
    int DurationMinutes = 15,
    bool HitlApproved = false);
