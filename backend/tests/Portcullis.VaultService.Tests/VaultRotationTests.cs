using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Application.DTOs;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Application.Services;
using Portcullis.VaultService.Domain.Enums;
using Portcullis.VaultService.Domain.Exceptions;
using Portcullis.VaultService.Infrastructure.Concurrency;
using Portcullis.VaultService.Infrastructure.Crypto;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService.Tests;

public sealed class VaultRotationTests
{
    private static (
        VaultDbContext Db,
        VaultSecretService SecretService,
        VaultRotationService RotationService,
        InMemoryTenantKeyRing KeyRing,
        InMemoryRotationLockProvider LockProvider) CreateSut()
    {
        var options = new DbContextOptionsBuilder<VaultDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;

        var db = new VaultDbContext(options);
        var keyRing = new InMemoryTenantKeyRing();
        var crypto = new AesGcmEnvelopeCryptoProvider();
        var generator = new CryptographicSecretGenerator();
        var lockProvider = new InMemoryRotationLockProvider();
        var secretService = new VaultSecretService(db, keyRing, crypto);
        var rotationService = new VaultRotationService(db, keyRing, crypto, generator, lockProvider);

        return (db, secretService, rotationService, keyRing, lockProvider);
    }

    [Fact]
    public async Task RotateSecret_GeneratesNewCredential_AndIncrementsSecretVersion()
    {
        var (_, secretService, rotationService, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        const string initialSecret = "initial-db-password";

        VaultSecretMetadataResponse created = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("prod-mysql-app", VaultTargetType.Database, initialSecret));

        VaultSecretMetadataResponse rotated = await rotationService.RotateSecretAsync(tenantId, created.SecretId);

        Assert.Equal(2, rotated.SecretVersion);
        RetrievedSecretResponse retrieved = await secretService.RetrieveSecretAsync(tenantId, created.SecretId);
        Assert.NotEqual(initialSecret, retrieved.PlaintextSecret);
        Assert.Equal(32, retrieved.PlaintextSecret.Length);
    }

    [Fact]
    public async Task RotateDueSecrets_OnlyRotatesExpiredSchedules()
    {
        var (_, secretService, rotationService, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        DateTimeOffset now = DateTimeOffset.UtcNow;

        VaultSecretMetadataResponse due = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("due-key", VaultTargetType.Ssh, "old-ssh-key", now.AddMinutes(-5)));

        VaultSecretMetadataResponse future = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("future-key", VaultTargetType.Ssh, "valid-ssh-key", now.AddDays(10)));

        IReadOnlyList<VaultSecretMetadataResponse> results = await rotationService.RotateDueSecretsAsync(tenantId, now);

        Assert.Single(results);
        Assert.Equal(due.SecretId, results[0].SecretId);
        Assert.Equal(2, results[0].SecretVersion);

        RetrievedSecretResponse futureAfter = await secretService.RetrieveSecretAsync(tenantId, future.SecretId);
        Assert.Equal(1, futureAfter.SecretVersion);
        Assert.Equal("valid-ssh-key", futureAfter.PlaintextSecret);
    }

    [Fact]
    public async Task ConcurrentRotation_ThrowsSecretRotationInProgressException()
    {
        var (_, secretService, rotationService, _, lockProvider) = CreateSut();
        Guid tenantId = Guid.NewGuid();

        VaultSecretMetadataResponse created = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("locked-secret", VaultTargetType.Cloud, "initial-cloud-key"));

        await using IAsyncDisposable? heldLock = await lockProvider.TryAcquireAsync(tenantId, created.SecretId);
        Assert.NotNull(heldLock);

        await Assert.ThrowsAsync<SecretRotationInProgressException>(() =>
            rotationService.RotateSecretAsync(tenantId, created.SecretId));
    }

    [Fact]
    public async Task RotateTenantKek_RewrapsDeksWithoutChangingPayload_AndPreservesZeroDowntimeReads()
    {
        var (db, secretService, rotationService, _, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();

        VaultSecretMetadataResponse s1 = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("secret-a", VaultTargetType.Database, "db-secret-alpha"));
        VaultSecretMetadataResponse s2 = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("secret-b", VaultTargetType.WebApp, "oauth-client-beta"));

        var before1 = await db.VaultSecrets.AsNoTracking().SingleAsync(x => x.Id == s1.SecretId);
        byte[] originalPayload = before1.EncryptedPayload.ToArray();
        byte[] originalPayloadNonce = before1.PayloadNonce.ToArray();
        byte[] originalDek = before1.EncryptedDek.ToArray();

        KekRotationSummary summary = await rotationService.RotateTenantKekAsync(tenantId);

        Assert.Equal(tenantId, summary.TenantId);
        Assert.Equal(2, summary.NewKeyVersion);
        Assert.Equal(2, summary.RewrappedSecretCount);

        var after1 = await db.VaultSecrets.AsNoTracking().SingleAsync(x => x.Id == s1.SecretId);
        Assert.Equal(2, after1.KeyVersion);
        Assert.Equal(originalPayload, after1.EncryptedPayload);
        Assert.Equal(originalPayloadNonce, after1.PayloadNonce);
        Assert.NotEqual(originalDek, after1.EncryptedDek);

        RetrievedSecretResponse r1 = await secretService.RetrieveSecretAsync(tenantId, s1.SecretId);
        RetrievedSecretResponse r2 = await secretService.RetrieveSecretAsync(tenantId, s2.SecretId);
        Assert.Equal("db-secret-alpha", r1.PlaintextSecret);
        Assert.Equal("oauth-client-beta", r2.PlaintextSecret);
        Assert.Equal(2, r1.KeyVersion);
    }

    [Fact]
    public async Task RetrieveSecret_SupportsOldKeyVersionDuringZeroDowntimeMigration()
    {
        var (_, secretService, _, keyRing, _) = CreateSut();
        Guid tenantId = Guid.NewGuid();

        VaultSecretMetadataResponse v1Secret = await secretService.StoreSecretAsync(
            tenantId,
            new StoreSecretRequest("legacy-v1-secret", VaultTargetType.Database, "still-readable-under-v1"));

        int v2 = await keyRing.RotateKekAsync(tenantId);
        Assert.Equal(2, v2);

        // Secret still has KeyVersion == 1 in DB, but RetrieveSecretAsync resolves v1 KEK seamlessly.
        RetrievedSecretResponse retrieved = await secretService.RetrieveSecretAsync(tenantId, v1Secret.SecretId);
        Assert.Equal("still-readable-under-v1", retrieved.PlaintextSecret);
        Assert.Equal(1, retrieved.KeyVersion);
    }
}
