using System.Collections.Concurrent;
using Portcullis.VaultService.Application.Interfaces;

namespace Portcullis.VaultService.Infrastructure.Concurrency;

/// <summary>
/// In-process per-secret rotation lock preventing concurrent credential rotations.
/// </summary>
public sealed class InMemoryRotationLockProvider : IRotationLockProvider
{
    private readonly ConcurrentDictionary<(Guid TenantId, Guid SecretId), SemaphoreSlim> _locks = new();

    public Task<IAsyncDisposable?> TryAcquireAsync(Guid tenantId, Guid secretId, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var semaphore = _locks.GetOrAdd((tenantId, secretId), _ => new SemaphoreSlim(1, 1));
        if (!semaphore.Wait(0))
        {
            return Task.FromResult<IAsyncDisposable?>(null);
        }

        return Task.FromResult<IAsyncDisposable?>(new LockHandle(semaphore));
    }

    private sealed class LockHandle(SemaphoreSlim semaphore) : IAsyncDisposable
    {
        private int _released;

        public ValueTask DisposeAsync()
        {
            if (Interlocked.Exchange(ref _released, 1) == 0)
            {
                semaphore.Release();
            }

            return ValueTask.CompletedTask;
        }
    }
}
