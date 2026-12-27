namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Output of AES-256-GCM envelope encryption containing wrapped DEK and encrypted payload.
/// </summary>
public sealed record EnvelopeEncryptResult(
    byte[] EncryptedPayload,
    byte[] PayloadNonce,
    byte[] PayloadTag,
    byte[] EncryptedDek,
    byte[] DekNonce,
    byte[] DekTag,
    int KeyVersion);
