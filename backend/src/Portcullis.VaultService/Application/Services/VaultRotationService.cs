using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Application.DTOs;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Domain.Entities;
using Portcullis.VaultService.Domain.Exceptions;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService.Application.Services;

/// <summary>
/// Handles automated credential rotation (with concurrency locking) and zero-downtime per-tenant KEK rotation.
/// </summary>
public sealed class VaultRotationService(
    VaultDbContext db,
    ITenantKeyRing keyRing,
    IEnvelopeCryptoProvider crypto,
    ISecretGenerator secretGenerator,
    IRotationLockProvider lockProvider)
{
    public async Task<VaultSecretMetadataResponse> RotateSecretAsync(
        Guid tenantId,
        Guid secretId,
        RotateSecretRequest? request = null,
        CancellationToken ct = default)
    {
        await using IAsyncDisposable? rotationLock = await lockProvider.TryAcquireAsync(tenantId, secretId, ct);
        if (rotationLock is null)
        {
            throw new SecretRotationInProgressException(secretId);
        }

        VaultSecretEntity? entity = await db.VaultSecrets
            .FirstOrDefaultAsync(s => s.Id == secretId, ct);

        if (entity is null)
        {
            throw new VaultSecretNotFoundException(secretId);
        }

        string nextPlaintext = string.IsNullOrEmpty(request?.NewPlaintextSecret)
            ? secretGenerator.GenerateSecret(entity.TargetType)
            : request.NewPlaintextSecret;

        (int keyVersion, byte[] kek) = await keyRing.GetActiveKekAsync(tenantId, ct);
        byte[] plaintextBytes = Encoding.UTF8.GetBytes(nextPlaintext);

        try
        {
            EnvelopeEncryptResult encrypted = crypto.Encrypt(tenantId, entity.Id, keyVersion, kek, plaintextBytes);
            DateTimeOffset now = DateTimeOffset.UtcNow;

            entity.EncryptedPayload = encrypted.EncryptedPayload;
            entity.PayloadNonce = encrypted.PayloadNonce;
            entity.PayloadTag = encrypted.PayloadTag;
            entity.EncryptedDek = encrypted.EncryptedDek;
            entity.DekNonce = encrypted.DekNonce;
            entity.DekTag = encrypted.DekTag;
            entity.KeyVersion = encrypted.KeyVersion;
            entity.SecretVersion += 1;
            entity.NextRotationAtUtc = request?.NextRotationAtUtc ?? entity.NextRotationAtUtc;
            entity.UpdatedAtUtc = now;

            await db.SaveChangesAsync(ct);

            return new VaultSecretMetadataResponse(
                entity.Id,
                entity.Name,
                entity.TargetType,
                entity.KeyVersion,
                entity.SecretVersion,
                entity.NextRotationAtUtc,
                entity.UpdatedAtUtc);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(kek);
            CryptographicOperations.ZeroMemory(plaintextBytes);
        }
    }

    public async Task<IReadOnlyList<VaultSecretMetadataResponse>> RotateDueSecretsAsync(
        Guid tenantId,
        DateTimeOffset asOfUtc,
        CancellationToken ct = default)
    {
        List<Guid> dueIds = await db.VaultSecrets
            .AsNoTracking()
            .Where(s => s.NextRotationAtUtc != null && s.NextRotationAtUtc <= asOfUtc)
            .Select(s => s.Id)
            .ToListAsync(ct);

        var rotated = new List<VaultSecretMetadataResponse>(dueIds.Count);
        foreach (Guid secretId in dueIds)
        {
            var result = await RotateSecretAsync(
                tenantId,
                secretId,
                new RotateSecretRequest(NextRotationAtUtc: asOfUtc.AddDays(30)),
                ct);
            rotated.Add(result);
        }

        return rotated;
    }

    public async Task<KekRotationSummary> RotateTenantKekAsync(Guid tenantId, CancellationToken ct = default)
    {
        int newKeyVersion = await keyRing.RotateKekAsync(tenantId, ct);
        byte[] newKek = await keyRing.GetKekByVersionAsync(tenantId, newKeyVersion, ct);
        var oldKekCache = new Dictionary<int, byte[]>();

        try
        {
            List<VaultSecretEntity> secrets = await db.VaultSecrets
                .Where(s => s.KeyVersion < newKeyVersion)
                .ToListAsync(ct);

            DateTimeOffset now = DateTimeOffset.UtcNow;
            foreach (VaultSecretEntity entity in secrets)
            {
                if (!oldKekCache.TryGetValue(entity.KeyVersion, out byte[]? oldKek))
                {
                    oldKek = await keyRing.GetKekByVersionAsync(tenantId, entity.KeyVersion, ct);
                    oldKekCache[entity.KeyVersion] = oldKek;
                }

                RewrapResult rewrapped = crypto.RewrapDek(
                    tenantId,
                    entity.Id,
                    oldKek,
                    newKek,
                    newKeyVersion,
                    entity.EncryptedDek,
                    entity.DekNonce,
                    entity.DekTag);

                entity.EncryptedDek = rewrapped.EncryptedDek;
                entity.DekNonce = rewrapped.DekNonce;
                entity.DekTag = rewrapped.DekTag;
                entity.KeyVersion = rewrapped.NewKeyVersion;
                entity.UpdatedAtUtc = now;
            }

            if (secrets.Count > 0)
            {
                await db.SaveChangesAsync(ct);
            }

            return new KekRotationSummary(tenantId, newKeyVersion, secrets.Count);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(newKek);
            foreach (byte[] oldKek in oldKekCache.Values)
            {
                CryptographicOperations.ZeroMemory(oldKek);
            }
        }
    }
}
