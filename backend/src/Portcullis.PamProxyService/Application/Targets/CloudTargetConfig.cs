using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Type-specific settings of a cloud role.
/// </summary>
public sealed record CloudTargetConfig(
    CloudProvider Provider,
    string RoleIdentifier,
    CloudCredentialMode CredentialMode,
    string? ExternalId = null,
    string? Region = null);
