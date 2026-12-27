using Portcullis.VaultService.Domain.Enums;

namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Non-sensitive metadata returned after storing or rotating a vault secret.
/// </summary>
public sealed record VaultSecretMetadataResponse(
    Guid SecretId,
    string Name,
    VaultTargetType TargetType,
    int KeyVersion,
    int SecretVersion,
    DateTimeOffset? NextRotationAtUtc,
    DateTimeOffset UpdatedAtUtc);
