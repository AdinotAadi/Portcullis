namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Output of re-wrapping an existing DEK under a new KEK version without decrypting the payload.
/// </summary>
public sealed record RewrapResult(
    byte[] EncryptedDek,
    byte[] DekNonce,
    byte[] DekTag,
    int NewKeyVersion);
