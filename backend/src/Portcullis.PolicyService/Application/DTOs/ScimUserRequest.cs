namespace Portcullis.PolicyService.Application.DTOs;

public sealed record ScimUserRequest(
    string ExternalId,
    string UserName,
    string DisplayName,
    string Department,
    bool Active = true);
