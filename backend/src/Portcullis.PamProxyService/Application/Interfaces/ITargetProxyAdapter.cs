using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Interfaces;

/// <summary>
/// Protocol-specific upstream connector that injects credentials without exposing them to the client.
/// </summary>
public interface ITargetProxyAdapter
{
    PamTargetType TargetType { get; }
    Task<string> OpenUpstreamConnectionAsync(string targetResource, string injectedCredential, CancellationToken ct = default);
}
