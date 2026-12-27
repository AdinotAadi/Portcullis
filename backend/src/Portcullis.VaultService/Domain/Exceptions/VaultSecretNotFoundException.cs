namespace Portcullis.VaultService.Domain.Exceptions;

/// <summary>
/// Raised when a requested secret does not exist in the tenant vault silo.
/// </summary>
public sealed class VaultSecretNotFoundException(Guid secretId)
    : Exception($"Vault secret '{secretId}' was not found.")
{
    public Guid SecretId { get; } = secretId;
}
