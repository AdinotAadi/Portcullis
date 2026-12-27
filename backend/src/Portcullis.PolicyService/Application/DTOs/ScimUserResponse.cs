namespace Portcullis.PolicyService.Application.DTOs;

public sealed record ScimUserResponse(
    Guid Id,
    string ExternalId,
    string UserName,
    string DisplayName,
    string Department,
    bool Active,
    IReadOnlyList<string> Schemas);
