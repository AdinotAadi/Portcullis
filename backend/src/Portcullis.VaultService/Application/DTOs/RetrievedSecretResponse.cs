using Portcullis.VaultService.Domain.Enums;

namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Decrypted secret returned to an authorized caller.
/// </summary>
public sealed record RetrievedSecretResponse(
    Guid SecretId,
    string Name,
    VaultTargetType TargetType,
    string PlaintextSecret,
    int KeyVersion,
    int SecretVersion,
    DateTimeOffset? NextRotationAtUtc,
    DateTimeOffset UpdatedAtUtc);
