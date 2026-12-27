namespace Portcullis.VaultService.Application.Interfaces;

/// <summary>
/// Resolves per-tenant Key Encryption Keys (KEKs) by version for envelope wrapping/unwrapping.
/// </summary>
public interface ITenantKeyRing
{
    Task<(int KeyVersion, byte[] KekBytes)> GetActiveKekAsync(Guid tenantId, CancellationToken ct = default);
    Task<byte[]> GetKekByVersionAsync(Guid tenantId, int keyVersion, CancellationToken ct = default);
    Task<int> RotateKekAsync(Guid tenantId, CancellationToken ct = default);
}
