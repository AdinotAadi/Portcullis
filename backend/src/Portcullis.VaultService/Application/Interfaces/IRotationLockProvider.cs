namespace Portcullis.VaultService.Application.Interfaces;

/// <summary>
/// Acquires an exclusive per-secret rotation lock to prevent concurrent rotation races.
/// </summary>
public interface IRotationLockProvider
{
    Task<IAsyncDisposable?> TryAcquireAsync(Guid tenantId, Guid secretId, CancellationToken ct = default);
}
