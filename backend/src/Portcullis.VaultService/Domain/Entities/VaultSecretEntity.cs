using Portcullis.VaultService.Domain.Enums;

namespace Portcullis.VaultService.Domain.Entities;

/// <summary>
/// Envelope-encrypted secret stored in &lt;tenantId&gt;_portcullis_vault (table: vault_secrets).
/// </summary>
public sealed class VaultSecretEntity
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public VaultTargetType TargetType { get; set; }
    public byte[] EncryptedPayload { get; set; } = [];
    public byte[] PayloadNonce { get; set; } = [];
    public byte[] PayloadTag { get; set; } = [];
    public byte[] EncryptedDek { get; set; } = [];
    public byte[] DekNonce { get; set; } = [];
    public byte[] DekTag { get; set; } = [];
    public int KeyVersion { get; set; }
    public int SecretVersion { get; set; }
    public DateTimeOffset? NextRotationAtUtc { get; set; }
    public DateTimeOffset UpdatedAtUtc { get; set; }
}
