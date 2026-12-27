namespace Portcullis.PolicyService.Application.DTOs;

public sealed record ScimGroupRequest(
    string ExternalId,
    string DisplayName,
    IReadOnlyList<Guid>? MemberUserIds = null);
