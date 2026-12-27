using System.Collections.Concurrent;
using System.Security.Cryptography;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Domain.Exceptions;

namespace Portcullis.VaultService.Infrastructure.Crypto;

/// <summary>
/// Thread-safe in-memory per-tenant KEK ring for local development and automated tests.
/// </summary>
public sealed class InMemoryTenantKeyRing : ITenantKeyRing
{
    private readonly ConcurrentDictionary<(Guid TenantId, int KeyVersion), byte[]> _keys = new();
    private readonly ConcurrentDictionary<Guid, int> _activeVersions = new();

    public Task<(int KeyVersion, byte[] KekBytes)> GetActiveKekAsync(Guid tenantId, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        int version = _activeVersions.GetOrAdd(tenantId, _ =>
        {
            byte[] initialKek = RandomNumberGenerator.GetBytes(32);
            _keys[(tenantId, 1)] = initialKek;
            return 1;
        });

        byte[] kek = _keys[(tenantId, version)];
        return Task.FromResult((version, kek.ToArray()));
    }

    public Task<byte[]> GetKekByVersionAsync(Guid tenantId, int keyVersion, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (!_keys.TryGetValue((tenantId, keyVersion), out byte[]? kek))
        {
            throw new VaultKeyNotFoundException(tenantId, keyVersion);
        }

        return Task.FromResult(kek.ToArray());
    }

    public Task<int> RotateKekAsync(Guid tenantId, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        return Task.FromResult(ProvisionNextKekVersion(tenantId));
    }

    public int ProvisionNextKekVersion(Guid tenantId)
    {
        int nextVersion = _activeVersions.AddOrUpdate(
            tenantId,
            _ =>
            {
                _keys[(tenantId, 1)] = RandomNumberGenerator.GetBytes(32);
                return 1;
            },
            (_, current) =>
            {
                int next = current + 1;
                _keys[(tenantId, next)] = RandomNumberGenerator.GetBytes(32);
                return next;
            });

        return nextVersion;
    }
}
