using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Audit;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Tests;

public sealed class PamTargetServiceTests
{
    private const string Fingerprint = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    private readonly FakeVaultSecretCatalog _vault = new();
    private readonly PamTargetService _sut;

    public PamTargetServiceTests()
    {
        var options = new DbContextOptionsBuilder<PamDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        _sut = new PamTargetService(new PamDbContext(options), _vault, new InMemoryJitAuditEmitter());
    }

    private static JsonElement Json(string json) => JsonDocument.Parse(json).RootElement.Clone();

    private TargetDefinitionRequest Ssh(string host = "10.0.4.12", string name = "bastion") => new(
        name, PamTargetType.Ssh, null, host, 22, "ops", _vault.Add(PamTargetType.Ssh),
        Json($$"""{"hostKeyFingerprintSha256":"{{Fingerprint}}","authMethod":"PrivateKey"}"""));

    private static TargetDefinitionRequest Web(string url, string mode = "OidcElevation", Guid? secret = null) => new(
        "portal", PamTargetType.WebApp, null, null, null, null, secret,
        Json($$"""{"url":"{{url}}","accessMode":"{{mode}}","role":"admin"}"""));

    [Fact]
    public async Task Register_StoresEnabledTargetAtVersion1()
    {
        var created = await _sut.RegisterAsync(Ssh());

        Assert.True(created.IsEnabled);
        Assert.Equal(1, created.Version);
        Assert.Single(await _sut.ListAsync(PamTargetType.Ssh, false));
    }

    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("127.1")]
    [InlineData("2130706433")]
    [InlineData("0.0.0.0")]
    [InlineData("169.254.169.254")]
    [InlineData("100.100.100.200")]
    [InlineData("::1")]
    [InlineData("::ffff:127.0.0.1")]
    [InlineData("fe80::1")]
    [InlineData("fd00:ec2::254")]
    [InlineData("localhost")]
    [InlineData("LOCALHOST.")]
    [InlineData("metadata.google.internal")]
    [InlineData("bad host")]
    public async Task Register_RejectsBlockedHost(string host) =>
        await Assert.ThrowsAsync<InvalidTargetException>(() => _sut.RegisterAsync(Ssh(host)));

    [Theory]
    [InlineData("http://app.corp.example")]
    [InlineData("https://user:pass@app.corp.example")]
    [InlineData("https://[::1]/")]
    [InlineData("https://169.254.169.254/latest")]
    public async Task Register_RejectsUnsafeUrl(string url) =>
        await Assert.ThrowsAsync<InvalidTargetException>(() => _sut.RegisterAsync(Web(url)));

    [Fact]
    public async Task Register_RejectsUnknownConfigField()
    {
        var request = Ssh() with
        {
            Config = Json($$"""{"hostKeyFingerprintSha256":"{{Fingerprint}}","authMethod":"Password","password":"x"}""")
        };

        await Assert.ThrowsAsync<InvalidTargetException>(() => _sut.RegisterAsync(request));
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("[]")]
    [InlineData("""{"hostKeyFingerprintSha256":null,"authMethod":"Password"}""")]
    [InlineData("""{"hostKeyFingerprintSha256":"md5:aa","authMethod":"Password"}""")]
    public async Task Register_RejectsIncompleteConfig(string config) =>
        await Assert.ThrowsAsync<InvalidTargetException>(
            () => _sut.RegisterAsync(Ssh() with { Config = Json(config) }));

    [Fact]
    public async Task Register_EnforcesSecretRules()
    {
        await Assert.ThrowsAsync<InvalidTargetException>(
            () => _sut.RegisterAsync(Ssh() with { VaultSecretId = null }));
        await Assert.ThrowsAsync<InvalidTargetException>(
            () => _sut.RegisterAsync(Ssh() with { VaultSecretId = Guid.NewGuid() }));
        await Assert.ThrowsAsync<InvalidTargetException>(
            () => _sut.RegisterAsync(Ssh() with { VaultSecretId = _vault.Add(PamTargetType.Database) }));
        await Assert.ThrowsAsync<InvalidTargetException>(
            () => _sut.RegisterAsync(Web("https://app.corp.example", secret: _vault.Add(PamTargetType.WebApp))));
    }

    [Fact]
    public async Task Register_FailsClosedWhenVaultIsDown()
    {
        var request = Ssh();
        _vault.Unavailable = true;

        await Assert.ThrowsAsync<VaultUnavailableException>(() => _sut.RegisterAsync(request));
        Assert.Empty(await _sut.ListAsync(null, true));
    }

    [Fact]
    public async Task Register_RejectsDuplicateName()
    {
        await _sut.RegisterAsync(Ssh());

        await Assert.ThrowsAsync<DuplicatePamTargetException>(() => _sut.RegisterAsync(Ssh()));
    }

    [Fact]
    public async Task Update_MovesVersionOnlyForConnectionChanges()
    {
        var request = Ssh();
        var created = await _sut.RegisterAsync(request);

        var renamed = await _sut.UpdateAsync(created.Id, request with { Name = "bastion-2", Version = 1 });
        var moved = await _sut.UpdateAsync(created.Id, request with { Host = "10.0.4.13", Version = 1 });

        Assert.Equal(1, renamed.Version);
        Assert.Equal(2, moved.Version);
        await Assert.ThrowsAsync<PamTargetConflictException>(
            () => _sut.UpdateAsync(created.Id, request with { Version = 1 }));
    }

    [Fact]
    public async Task Update_CannotChangeType()
    {
        var created = await _sut.RegisterAsync(Ssh());

        await Assert.ThrowsAsync<InvalidTargetException>(
            () => _sut.UpdateAsync(created.Id, Web("https://app.corp.example") with { Version = 1 }));
    }

    [Fact]
    public async Task Disable_HidesTargetFromPicker()
    {
        var created = await _sut.RegisterAsync(Ssh());

        await _sut.SetEnabledAsync(created.Id, false);

        Assert.Empty(await _sut.ListAsync(null, false));
        Assert.Single(await _sut.ListAsync(null, true));
    }
}
