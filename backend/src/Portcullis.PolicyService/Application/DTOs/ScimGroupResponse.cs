namespace Portcullis.PolicyService.Application.DTOs;

public sealed record ScimGroupResponse(
    Guid Id,
    string ExternalId,
    string DisplayName,
    IReadOnlyList<Guid> MemberUserIds,
    IReadOnlyList<string> Schemas);
