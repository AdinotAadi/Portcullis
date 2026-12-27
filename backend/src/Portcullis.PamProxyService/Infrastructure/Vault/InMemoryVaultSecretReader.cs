using System.Collections.Concurrent;
using Portcullis.PamProxyService.Application.Interfaces;

namespace Portcullis.PamProxyService.Infrastructure.Vault;

/// <summary>
/// In-memory vault secret reader for local development and automated tests.
/// </summary>
public sealed class InMemoryVaultSecretReader : IVaultSecretReader
{
    private readonly ConcurrentDictionary<(Guid TenantId, Guid SecretId), string> _secrets = new();

    public void SeedSecret(Guid tenantId, Guid secretId, string secretValue)
    {
        _secrets[(tenantId, secretId)] = secretValue;
    }

    public Task<string> GetSecretAsync(Guid tenantId, Guid secretId, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (!_secrets.TryGetValue((tenantId, secretId), out string? value))
        {
            throw new KeyNotFoundException($"Vault secret '{secretId}' for tenant '{tenantId}' was not found.");
        }

        return Task.FromResult(value);
    }
}
