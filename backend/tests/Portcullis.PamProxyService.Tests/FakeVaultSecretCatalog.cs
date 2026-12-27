using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;

namespace Portcullis.PamProxyService.Tests;

internal sealed class FakeVaultSecretCatalog : IVaultSecretCatalog
{
    private readonly Dictionary<Guid, PamTargetType> _secrets = [];

    public bool Unavailable { get; set; }

    public Guid Add(PamTargetType type)
    {
        var id = Guid.NewGuid();
        _secrets[id] = type;
        return id;
    }

    public Task<PamTargetType?> FindTypeAsync(Guid secretId, CancellationToken ct = default) =>
        Unavailable
            ? throw new VaultUnavailableException("down")
            : Task.FromResult<PamTargetType?>(_secrets.TryGetValue(secretId, out var type) ? type : null);
}
