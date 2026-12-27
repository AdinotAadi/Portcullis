using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Type-specific settings of a custom API.
/// </summary>
public sealed record CustomApiTargetConfig(
    string BaseUrl,
    WebAccessMode AccessMode,
    IReadOnlyList<string> Scopes);
