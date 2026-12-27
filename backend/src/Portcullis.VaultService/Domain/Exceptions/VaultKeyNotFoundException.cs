namespace Portcullis.VaultService.Domain.Exceptions;

/// <summary>
/// Raised when a tenant KEK version cannot be resolved from the key ring.
/// </summary>
public sealed class VaultKeyNotFoundException(Guid tenantId, int keyVersion)
    : Exception($"KEK version {keyVersion} for tenant '{tenantId}' was not found.")
{
    public Guid TenantId { get; } = tenantId;
    public int KeyVersion { get; } = keyVersion;
}
