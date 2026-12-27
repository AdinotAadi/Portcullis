using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Application.DTOs;
using Portcullis.VaultService.Application.Services;
using Portcullis.VaultService.Domain.Enums;
using Portcullis.VaultService.Domain.Exceptions;
using Portcullis.VaultService.Infrastructure.Crypto;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService.Tests;

public sealed class VaultEnvelopeEncryptionTests
{
    private static (VaultDbContext Db, VaultSecretService Service, AesGcmEnvelopeCryptoProvider Crypto, InMemoryTenantKeyRing KeyRing) CreateSut()
    {
        var options = new DbContextOptionsBuilder<VaultDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;

        var db = new VaultDbContext(options);
        var keyRing = new InMemoryTenantKeyRing();
        var crypto = new AesGcmEnvelopeCryptoProvider();
        var service = new VaultSecretService(db, keyRing, crypto);
        return (db, service, crypto, keyRing);
    }

    [Fact]
    public async Task StoreAndRetrieveSecret_RoundTripSucceeds_AndStoresCiphertext()
    {
        var (db, service, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        const string plaintext = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyData";

        VaultSecretMetadataResponse stored = await service.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("prod-bastion-key", VaultTargetType.Ssh, plaintext));

        Assert.Equal("prod-bastion-key", stored.Name);
        Assert.Equal(VaultTargetType.Ssh, stored.TargetType);
        Assert.Equal(1, stored.KeyVersion);
        Assert.Equal(1, stored.SecretVersion);

        var persisted = await db.VaultSecrets.AsNoTracking().SingleAsync(s => s.Id == stored.SecretId);
        Assert.NotEqual(Encoding.UTF8.GetBytes(plaintext), persisted.EncryptedPayload);
        Assert.Equal(32, persisted.EncryptedDek.Length);
        Assert.Equal(12, persisted.PayloadNonce.Length);
        Assert.Equal(16, persisted.PayloadTag.Length);

        RetrievedSecretResponse retrieved = await service.RetrieveSecretAsync(tenantId, stored.SecretId);
        Assert.Equal(plaintext, retrieved.PlaintextSecret);
        Assert.Equal(stored.SecretId, retrieved.SecretId);
    }

    [Fact]
    public async Task CrossTenantAadTamper_ThrowsAuthenticationTagMismatchException()
    {
        var (_, service, crypto, keyRing) = CreateSut();
        Guid tenantA = Guid.NewGuid();
        Guid tenantB = Guid.NewGuid();

        VaultSecretMetadataResponse stored = await service.StoreSecretAsync(
            tenantA,
            new StoreSecretRequest("db-root-password", VaultTargetType.Database, "SuperSecretDbPass!99"));

        // Even if an attacker obtains tenantA's KEK bytes, decrypting under tenantB's AAD must fail.
        (_, byte[] tenantAKek) = await keyRing.GetActiveKekAsync(tenantA);
        var (db, _, _, _) = CreateSut();
        _ = db;

        byte[] dummyPlaintext = Encoding.UTF8.GetBytes("SuperSecretDbPass!99");
        EnvelopeEncryptResult envelope = crypto.Encrypt(tenantA, stored.SecretId, 1, tenantAKek, dummyPlaintext);

        Assert.Throws<AuthenticationTagMismatchException>(() =>
            crypto.Decrypt(tenantB, stored.SecretId, tenantAKek, envelope));
    }

    [Fact]
    public async Task CiphertextTamper_ThrowsAuthenticationTagMismatchException()
    {
        var (db, service, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();

        VaultSecretMetadataResponse stored = await service.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("aws-prod-role", VaultTargetType.Cloud, "arn:aws:iam::123456789012:role/Admin"));

        var entity = await db.VaultSecrets.SingleAsync(s => s.Id == stored.SecretId);
        byte[] tampered = entity.EncryptedPayload.ToArray();
        tampered[0] ^= 0xFF;
        entity.EncryptedPayload = tampered;
        await db.SaveChangesAsync();

        await Assert.ThrowsAsync<AuthenticationTagMismatchException>(() =>
            service.RetrieveSecretAsync(tenantId, stored.SecretId));
    }

    [Fact]
    public async Task DuplicateSecretName_ThrowsDuplicateVaultSecretException()
    {
        var (_, service, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();

        await service.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("shared-api-token", VaultTargetType.WebApp, "token-v1"));

        await Assert.ThrowsAsync<DuplicateVaultSecretException>(() =>
            service.StoreSecretAsync(
                tenantId,
                new StoreSecretRequest("shared-api-token", VaultTargetType.WebApp, "token-v2")));
    }

    [Fact]
    public async Task MissingSecret_ThrowsVaultSecretNotFoundException()
    {
        var (_, service, _, _) = CreateSut();

        await Assert.ThrowsAsync<VaultSecretNotFoundException>(() =>
            service.RetrieveSecretAsync(Guid.NewGuid(), Guid.NewGuid()));
    }

    [Fact]
    public async Task IdenticalPlaintexts_ProduceDistinctDeksAndCiphertexts()
    {
        var (db, service, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        const string sameSecret = "identical-secret-value";

        VaultSecretMetadataResponse first = await service.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("secret-one", VaultTargetType.Database, sameSecret));
        VaultSecretMetadataResponse second = await service.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("secret-two", VaultTargetType.Database, sameSecret));

        var e1 = await db.VaultSecrets.AsNoTracking().SingleAsync(s => s.Id == first.SecretId);
        var e2 = await db.VaultSecrets.AsNoTracking().SingleAsync(s => s.Id == second.SecretId);

        Assert.NotEqual(e1.EncryptedDek, e2.EncryptedDek);
        Assert.NotEqual(e1.EncryptedPayload, e2.EncryptedPayload);
        Assert.NotEqual(e1.PayloadNonce, e2.PayloadNonce);
    }
}
