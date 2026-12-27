using OpenIddict.Abstractions;
using Portcullis.IdentityService.Application.DTOs;

namespace Portcullis.IdentityService.Application.Services;

public sealed class OidcClientService(IOpenIddictApplicationManager applicationManager)
{
    public async Task RegisterClientAsync(OidcClientRegistrationRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.ClientId))
        {
            throw new ArgumentException("ClientId is required.", nameof(request));
        }

        if (request.RedirectUris.Count == 0)
        {
            throw new ArgumentException("At least one exact redirect URI is required.", nameof(request));
        }

        var validatedUris = new List<Uri>(request.RedirectUris.Count);
        foreach (var rawUri in request.RedirectUris)
        {
            if (rawUri.Contains('*') || !Uri.TryCreate(rawUri, UriKind.Absolute, out var uri))
            {
                throw new ArgumentException($"Invalid or wildcard redirect URI '{rawUri}' (RFC 9700).", nameof(request));
            }

            if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) &&
                !uri.IsLoopback)
            {
                throw new ArgumentException($"Non-loopback redirect URI '{rawUri}' must use HTTPS.", nameof(request));
            }

            validatedUris.Add(uri);
        }

        var descriptor = new OpenIddictApplicationDescriptor
        {
            ClientId = request.ClientId.Trim(),
            DisplayName = request.DisplayName.Trim(),
            ClientType = request.IsConfidential
                ? OpenIddictConstants.ClientTypes.Confidential
                : OpenIddictConstants.ClientTypes.Public,
            ClientSecret = request.IsConfidential ? request.ClientSecret : null,
            Permissions =
            {
                OpenIddictConstants.Permissions.Endpoints.Authorization,
                OpenIddictConstants.Permissions.Endpoints.Token,
                OpenIddictConstants.Permissions.GrantTypes.AuthorizationCode,
                OpenIddictConstants.Permissions.GrantTypes.RefreshToken,
                OpenIddictConstants.Permissions.ResponseTypes.Code,
                OpenIddictConstants.Permissions.Scopes.Profile,
                OpenIddictConstants.Permissions.Scopes.Email
            },
            Requirements =
            {
                OpenIddictConstants.Requirements.Features.ProofKeyForCodeExchange
            }
        };

        foreach (var uri in validatedUris)
        {
            descriptor.RedirectUris.Add(uri);
        }

        await applicationManager.CreateAsync(descriptor, ct);
    }
}
