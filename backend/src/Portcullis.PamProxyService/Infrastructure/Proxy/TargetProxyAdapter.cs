using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Infrastructure.Proxy;

/// <summary>
/// Protocol-specific proxy adapter simulating upstream credential injection for a target type.
/// </summary>
public sealed class TargetProxyAdapter(PamTargetType targetType) : ITargetProxyAdapter
{
    public PamTargetType TargetType { get; } = targetType;

    public Task<string> OpenUpstreamConnectionAsync(
        string targetResource,
        string injectedCredential,
        CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (string.IsNullOrEmpty(injectedCredential))
        {
            throw new ArgumentException("Injected credential cannot be empty.", nameof(injectedCredential));
        }

        // Return an opaque upstream connection handle; never echo the injected credential.
        return Task.FromResult($"proxy://{TargetType.ToString().ToLowerInvariant()}/{targetResource}");
    }
}
