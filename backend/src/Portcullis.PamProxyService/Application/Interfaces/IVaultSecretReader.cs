namespace Portcullis.PamProxyService.Application.Interfaces;

/// <summary>
/// Retrieves decrypted target credentials from VaultService strictly in memory for proxy injection.
/// </summary>
public interface IVaultSecretReader
{
    Task<string> GetSecretAsync(Guid tenantId, Guid secretId, CancellationToken ct = default);
}
