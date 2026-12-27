using Portcullis.VaultService.Application.DTOs;

namespace Portcullis.VaultService.Application.Interfaces;

/// <summary>
/// NIST SP 800-57 AES-256-GCM envelope encryption provider binding tenant_id and secret_id as AAD.
/// </summary>
public interface IEnvelopeCryptoProvider
{
    EnvelopeEncryptResult Encrypt(
        Guid tenantId,
        Guid secretId,
        int keyVersion,
        byte[] kek,
        ReadOnlySpan<byte> plaintext);

    byte[] Decrypt(
        Guid tenantId,
        Guid secretId,
        byte[] kek,
        EnvelopeEncryptResult envelope);

    RewrapResult RewrapDek(
        Guid tenantId,
        Guid secretId,
        byte[] oldKek,
        byte[] newKek,
        int newKeyVersion,
        byte[] encryptedDek,
        byte[] dekNonce,
        byte[] dekTag);
}
