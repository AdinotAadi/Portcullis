using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Domain.Entities;
using Portcullis.VaultService.Domain.Exceptions;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService.Infrastructure.Crypto;

/// <summary>
/// Persists tenant KEKs in the vault silo, wrapped with AES-256-GCM. The tenant and version are
/// authenticated data, so a row does not unwrap for another tenant or version.
/// </summary>
public sealed class DatabaseTenantKeyRing(VaultDbContext db, VaultMasterKey masterKey) : ITenantKeyRing
{
    private const int KeySizeBytes = 32;
    private const int NonceSizeBytes = 12;
    private const int TagSizeBytes = 16;

    public async Task<(int KeyVersion, byte[] KekBytes)> GetActiveKekAsync(Guid tenantId, CancellationToken ct = default)
    {
        TenantKekEntity? active = await FindActiveAsync(ct);
        if (active is null)
        {
            try
            {
                await AddVersionAsync(tenantId, 1, ct);
            }
            catch (DbUpdateException)
            {
                // Another request created version 1 first. Use that row.
            }

            active = await FindActiveAsync(ct) ?? throw new VaultKeyNotFoundException(tenantId, 1);
        }

        return (active.Version, Unwrap(tenantId, active));
    }

    public async Task<byte[]> GetKekByVersionAsync(Guid tenantId, int keyVersion, CancellationToken ct = default)
    {
        TenantKekEntity entity = await db.TenantKeks
            .AsNoTracking()
            .FirstOrDefaultAsync(x => x.Version == keyVersion, ct)
            ?? throw new VaultKeyNotFoundException(tenantId, keyVersion);

        return Unwrap(tenantId, entity);
    }

    public async Task<int> RotateKekAsync(Guid tenantId, CancellationToken ct = default)
    {
        (int current, byte[] kek) = await GetActiveKekAsync(tenantId, ct);
        CryptographicOperations.ZeroMemory(kek);

        await AddVersionAsync(tenantId, current + 1, ct);
        return current + 1;
    }

    private Task<TenantKekEntity?> FindActiveAsync(CancellationToken ct) =>
        db.TenantKeks.AsNoTracking().OrderByDescending(x => x.Version).FirstOrDefaultAsync(ct);

    private async Task AddVersionAsync(Guid tenantId, int version, CancellationToken ct)
    {
        byte[] kek = RandomNumberGenerator.GetBytes(KeySizeBytes);
        var entity = new TenantKekEntity
        {
            Version = version,
            WrappedKey = new byte[KeySizeBytes],
            Nonce = RandomNumberGenerator.GetBytes(NonceSizeBytes),
            Tag = new byte[TagSizeBytes],
            CreatedAtUtc = DateTimeOffset.UtcNow
        };

        try
        {
            using var aes = new AesGcm(masterKey.Bytes, TagSizeBytes);
            aes.Encrypt(entity.Nonce, kek, entity.WrappedKey, entity.Tag, AssociatedData(tenantId, version));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(kek);
        }

        db.TenantKeks.Add(entity);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        finally
        {
            db.Entry(entity).State = EntityState.Detached;
        }
    }

    private byte[] Unwrap(Guid tenantId, TenantKekEntity entity)
    {
        byte[] kek = new byte[KeySizeBytes];
        using var aes = new AesGcm(masterKey.Bytes, TagSizeBytes);
        aes.Decrypt(entity.Nonce, entity.WrappedKey, entity.Tag, kek, AssociatedData(tenantId, entity.Version));
        return kek;
    }

    private static byte[] AssociatedData(Guid tenantId, int version) =>
        Encoding.UTF8.GetBytes($"portcullis:kek:{tenantId:D}:{version}");
}
