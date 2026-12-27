using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Interfaces;

/// <summary>
/// Looks up a vault secret without its plaintext.
/// </summary>
public interface IVaultSecretCatalog
{
    /// <summary>Returns the target type of the secret, or null if the secret does not exist.</summary>
    Task<PamTargetType?> FindTypeAsync(Guid secretId, CancellationToken ct = default);
}
