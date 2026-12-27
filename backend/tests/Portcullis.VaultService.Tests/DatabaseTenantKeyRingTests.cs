using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Infrastructure.Crypto;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService.Tests;

public sealed class DatabaseTenantKeyRingTests
{
    private readonly string _database = Guid.NewGuid().ToString("N");
    private readonly byte[] _masterKey = RandomNumberGenerator.GetBytes(32);
    private readonly Guid _tenantId = Guid.NewGuid();

    private VaultDbContext NewDb() =>
        new(new DbContextOptionsBuilder<VaultDbContext>().UseInMemoryDatabase(_database).Options);

    private DatabaseTenantKeyRing NewRing(byte[]? masterKey = null) =>
        new(NewDb(), new VaultMasterKey(masterKey ?? _masterKey));

    [Fact]
    public async Task ActiveKek_SurvivesRestart()
    {
        var first = await NewRing().GetActiveKekAsync(_tenantId);
        var second = await NewRing().GetActiveKekAsync(_tenantId);

        Assert.Equal(1, second.KeyVersion);
        Assert.Equal(first.KekBytes, second.KekBytes);
    }

    [Fact]
    public async Task StoredKek_IsNotPlaintext()
    {
        var active = await NewRing().GetActiveKekAsync(_tenantId);

        var stored = await NewDb().TenantKeks.SingleAsync();

        Assert.NotEqual(active.KekBytes, stored.WrappedKey);
    }

    [Fact]
    public async Task Rotate_AddsVersion_AndKeepsOldVersionReadable()
    {
        var v1 = await NewRing().GetActiveKekAsync(_tenantId);

        int version = await NewRing().RotateKekAsync(_tenantId);

        Assert.Equal(2, version);
        Assert.Equal(2, (await NewRing().GetActiveKekAsync(_tenantId)).KeyVersion);
        Assert.Equal(v1.KekBytes, await NewRing().GetKekByVersionAsync(_tenantId, 1));
    }

    [Fact]
    public async Task WrongMasterKey_FailsClosed()
    {
        await NewRing().GetActiveKekAsync(_tenantId);

        await Assert.ThrowsAnyAsync<CryptographicException>(
            () => NewRing(RandomNumberGenerator.GetBytes(32)).GetActiveKekAsync(_tenantId));
    }

    [Fact]
    public async Task OtherTenant_CannotUnwrapKek()
    {
        await NewRing().GetActiveKekAsync(_tenantId);

        await Assert.ThrowsAnyAsync<CryptographicException>(
            () => NewRing().GetActiveKekAsync(Guid.NewGuid()));
    }

    [Theory]
    [InlineData("")]
    [InlineData("not-base64")]
    [InlineData("c2hvcnQ=")]
    public void MasterKey_RejectsInvalidValue(string value) =>
        Assert.Throws<InvalidOperationException>(() => VaultMasterKey.FromBase64(value));
}
