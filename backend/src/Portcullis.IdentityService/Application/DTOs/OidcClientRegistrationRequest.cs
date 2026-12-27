namespace Portcullis.IdentityService.Application.DTOs;

public sealed record OidcClientRegistrationRequest(
    string ClientId,
    string DisplayName,
    IReadOnlyList<string> RedirectUris,
    bool IsConfidential = false,
    string? ClientSecret = null);
