namespace Portcullis.VaultService.Domain.Entities;

/// <summary>
/// One version of a tenant KEK, wrapped by the service master key (table: tenant_keks).
/// </summary>
public sealed class TenantKekEntity
{
    public int Version { get; set; }
    public byte[] WrappedKey { get; set; } = [];
    public byte[] Nonce { get; set; } = [];
    public byte[] Tag { get; set; } = [];
    public DateTimeOffset CreatedAtUtc { get; set; }
}
