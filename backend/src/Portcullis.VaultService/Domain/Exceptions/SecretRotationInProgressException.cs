namespace Portcullis.VaultService.Domain.Exceptions;

/// <summary>
/// Raised when a concurrent rotation is already in progress for the target secret.
/// </summary>
public sealed class SecretRotationInProgressException(Guid secretId)
    : Exception($"Rotation is already in progress for vault secret '{secretId}'.")
{
    public Guid SecretId { get; } = secretId;
}
