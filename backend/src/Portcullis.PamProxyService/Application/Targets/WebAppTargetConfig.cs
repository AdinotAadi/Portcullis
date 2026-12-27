using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Type-specific settings of a web application.
/// </summary>
public sealed record WebAppTargetConfig(
    string Url,
    WebAccessMode AccessMode,
    string Role);
