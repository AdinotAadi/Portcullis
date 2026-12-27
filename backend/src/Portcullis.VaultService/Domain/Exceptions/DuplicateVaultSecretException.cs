namespace Portcullis.VaultService.Domain.Exceptions;

/// <summary>
/// Raised when a secret with the same name already exists in the tenant vault silo.
/// </summary>
public sealed class DuplicateVaultSecretException(string name)
    : Exception($"A vault secret named '{name}' already exists.")
{
    public string SecretName { get; } = name;
}
