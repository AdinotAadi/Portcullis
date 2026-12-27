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
/// Manages envelope-encrypted secret storage and retrieval in the per-tenant vault silo.
/// </summary>
public sealed class VaultSecretService(
    VaultDbContext db,
    ITenantKeyRing keyRing,
    IEnvelopeCryptoProvider crypto)
{
    public async Task<VaultSecretMetadataResponse> StoreSecretAsync(
        Guid tenantId,
        StoreSecretRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(request.Name))
        {
            throw new ArgumentException("Secret name is required.", nameof(request));
        }

        if (string.IsNullOrEmpty(request.PlaintextSecret))
        {
            throw new ArgumentException("Plaintext secret cannot be empty.", nameof(request));
        }

        string normalizedName = request.Name.Trim();
        bool exists = await db.VaultSecrets
            .AsNoTracking()
            .AnyAsync(s => s.Name == normalizedName, ct);

        if (exists)
        {
            throw new DuplicateVaultSecretException(normalizedName);
        }

        Guid secretId = Guid.NewGuid();
        (int keyVersion, byte[] kek) = await keyRing.GetActiveKekAsync(tenantId, ct);
        byte[] plaintextBytes = Encoding.UTF8.GetBytes(request.PlaintextSecret);

        try
        {
            EnvelopeEncryptResult encrypted = crypto.Encrypt(tenantId, secretId, keyVersion, kek, plaintextBytes);
            DateTimeOffset now = DateTimeOffset.UtcNow;

            var entity = new VaultSecretEntity
            {
                Id = secretId,
                Name = normalizedName,
                TargetType = request.TargetType,
                EncryptedPayload = encrypted.EncryptedPayload,
                PayloadNonce = encrypted.PayloadNonce,
                PayloadTag = encrypted.PayloadTag,
                EncryptedDek = encrypted.EncryptedDek,
                DekNonce = encrypted.DekNonce,
                DekTag = encrypted.DekTag,
                KeyVersion = encrypted.KeyVersion,
                SecretVersion = 1,
                NextRotationAtUtc = request.NextRotationAtUtc,
                UpdatedAtUtc = now
            };

            db.VaultSecrets.Add(entity);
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

    public async Task<RetrievedSecretResponse> RetrieveSecretAsync(
        Guid tenantId,
        Guid secretId,
        CancellationToken ct = default)
    {
        VaultSecretEntity? entity = await db.VaultSecrets
            .AsNoTracking()
            .FirstOrDefaultAsync(s => s.Id == secretId, ct);

        if (entity is null)
        {
            throw new VaultSecretNotFoundException(secretId);
        }

        byte[] kek = await keyRing.GetKekByVersionAsync(tenantId, entity.KeyVersion, ct);
        byte[]? plaintextBytes = null;

        try
        {
            var envelope = new EnvelopeEncryptResult(
                entity.EncryptedPayload,
                entity.PayloadNonce,
                entity.PayloadTag,
                entity.EncryptedDek,
                entity.DekNonce,
                entity.DekTag,
                entity.KeyVersion);

            plaintextBytes = crypto.Decrypt(tenantId, entity.Id, kek, envelope);
            string plaintext = Encoding.UTF8.GetString(plaintextBytes);

            return new RetrievedSecretResponse(
                entity.Id,
                entity.Name,
                entity.TargetType,
                plaintext,
                entity.KeyVersion,
                entity.SecretVersion,
                entity.NextRotationAtUtc,
                entity.UpdatedAtUtc);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(kek);
            if (plaintextBytes is not null)
            {
                CryptographicOperations.ZeroMemory(plaintextBytes);
            }
        }
    }
}
