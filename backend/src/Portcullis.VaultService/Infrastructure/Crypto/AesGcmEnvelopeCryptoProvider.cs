using System.Security.Cryptography;
using System.Text;
using Portcullis.VaultService.Application.DTOs;
using Portcullis.VaultService.Application.Interfaces;

namespace Portcullis.VaultService.Infrastructure.Crypto;

/// <summary>
/// AES-256-GCM envelope encryption using per-secret random DEKs wrapped by a per-tenant KEK,
/// binding tenant_id and secret_id in Associated Authenticated Data (AAD).
/// </summary>
public sealed class AesGcmEnvelopeCryptoProvider : IEnvelopeCryptoProvider
{
    private const int KeySizeBytes = 32;
    private const int NonceSizeBytes = 12;
    private const int TagSizeBytes = 16;

    public EnvelopeEncryptResult Encrypt(
        Guid tenantId,
        Guid secretId,
        int keyVersion,
        byte[] kek,
        ReadOnlySpan<byte> plaintext)
    {
        ArgumentNullException.ThrowIfNull(kek);
        if (kek.Length != KeySizeBytes)
        {
            throw new ArgumentException($"KEK must be {KeySizeBytes} bytes (AES-256).", nameof(kek));
        }

        byte[] aad = BuildAad(tenantId, secretId);
        byte[] dek = RandomNumberGenerator.GetBytes(KeySizeBytes);
        byte[] dekNonce = RandomNumberGenerator.GetBytes(NonceSizeBytes);
        byte[] encryptedDek = new byte[KeySizeBytes];
        byte[] dekTag = new byte[TagSizeBytes];

        byte[] payloadNonce = RandomNumberGenerator.GetBytes(NonceSizeBytes);
        byte[] encryptedPayload = new byte[plaintext.Length];
        byte[] payloadTag = new byte[TagSizeBytes];

        try
        {
            using (var kekAes = new AesGcm(kek, TagSizeBytes))
            {
                kekAes.Encrypt(dekNonce, dek, encryptedDek, dekTag, aad);
            }

            using (var dekAes = new AesGcm(dek, TagSizeBytes))
            {
                dekAes.Encrypt(payloadNonce, plaintext, encryptedPayload, payloadTag, aad);
            }

            return new EnvelopeEncryptResult(
                encryptedPayload,
                payloadNonce,
                payloadTag,
                encryptedDek,
                dekNonce,
                dekTag,
                keyVersion);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(dek);
        }
    }

    public byte[] Decrypt(
        Guid tenantId,
        Guid secretId,
        byte[] kek,
        EnvelopeEncryptResult envelope)
    {
        ArgumentNullException.ThrowIfNull(kek);
        ArgumentNullException.ThrowIfNull(envelope);
        if (kek.Length != KeySizeBytes)
        {
            throw new ArgumentException($"KEK must be {KeySizeBytes} bytes (AES-256).", nameof(kek));
        }

        byte[] aad = BuildAad(tenantId, secretId);
        byte[] dek = new byte[envelope.EncryptedDek.Length];
        byte[] plaintext = new byte[envelope.EncryptedPayload.Length];

        try
        {
            using (var kekAes = new AesGcm(kek, TagSizeBytes))
            {
                kekAes.Decrypt(envelope.DekNonce, envelope.EncryptedDek, envelope.DekTag, dek, aad);
            }

            using (var dekAes = new AesGcm(dek, TagSizeBytes))
            {
                dekAes.Decrypt(envelope.PayloadNonce, envelope.EncryptedPayload, envelope.PayloadTag, plaintext, aad);
            }

            return plaintext;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(dek);
        }
    }

    private static byte[] BuildAad(Guid tenantId, Guid secretId)
    {
        return Encoding.UTF8.GetBytes($"portcullis:vault:v1:{tenantId:N}:{secretId:N}");
    }
}
