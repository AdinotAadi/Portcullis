using Microsoft.EntityFrameworkCore;
using Portcullis.ControlPlane;
using Portcullis.Shared.Tenancy;

namespace Portcullis.ControlPlane.Tests;

public sealed class TenantSiloRegistryTests
{
    private static ControlPlaneDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<ControlPlaneDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new ControlPlaneDbContext(options);
    }

    [Theory]
    [InlineData("acme.localhost:8080", "acme")]
    [InlineData("acme.portcullis.local", "acme")]
    [InlineData("my-org-1.auth.portcullis.io", "my-org-1")]
    public void ExtractSlugFromHost_ValidSubdomain_ReturnsNormalizedSlug(string host, string expectedSlug)
    {
        var slug = SubdomainTenantParser.ExtractSlug(host);
        Assert.Equal(expectedSlug, slug);
    }

    [Theory]
    [InlineData("")]
    [InlineData("localhost:8080")]
    [InlineData("127.0.0.1:8080")]
    [InlineData("ab.localhost")]
    [InlineData("-bad.localhost")]
    [InlineData("bad;drop.localhost")]
    public void ExtractSlugFromHost_InvalidOrMissingSubdomain_Throws(string host)
    {
        Assert.Throws<InvalidTenantHostException>(() => SubdomainTenantParser.ExtractSlug(host));
    }

    [Fact]
    public void BuildSiloDatabaseName_ValidServiceAndTenantId_ReturnsSafeIdentifier()
    {
        var tenantId = Guid.Parse("11111111-2222-3333-4444-555555555555");
        var dbName = TenantSiloNaming.BuildDatabaseName(PortcullisService.Identity, tenantId);
        Assert.Equal("portcullis_identity_11111111222233334444555555555555", dbName);
    }

    [Fact]
    public async Task ProvisionAndResolveTenant_ActiveTenant_ReturnsSiloContext()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);

        var created = await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);
        var resolved = await registry.ResolveByHostAsync("acme.localhost:8080", PortcullisService.Identity, expectedSessionTenantId: null, CancellationToken.None);

        Assert.Equal(created.Id, resolved.TenantId);
        Assert.Equal("acme", resolved.Slug);
        Assert.Equal(TenantSiloNaming.BuildDatabaseName(PortcullisService.Identity, created.Id), resolved.DatabaseName);
    }

    [Fact]
    public async Task ResolveTenant_SuspendedTenant_ThrowsTenantSuspendedException()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);

        var created = await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);
        await registry.SuspendTenantAsync(created.Id, CancellationToken.None);

        await Assert.ThrowsAsync<TenantSuspendedException>(() =>
            registry.ResolveByHostAsync("acme.localhost:8080", PortcullisService.Identity, expectedSessionTenantId: created.Id, CancellationToken.None));
    }

    [Fact]
    public async Task ResolveTenant_SessionTenantMismatch_ThrowsTenantMismatchException()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);

        await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);
        var otherTenant = await registry.CreateTenantAsync("globex", "Globex Inc", CancellationToken.None);

        await Assert.ThrowsAsync<TenantMismatchException>(() =>
            registry.ResolveByHostAsync("acme.localhost:8080", PortcullisService.Identity, expectedSessionTenantId: otherTenant.Id, CancellationToken.None));
    }

    [Fact]
    public async Task CreateTenant_DuplicateSlug_ThrowsDuplicateTenantException()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);

        await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);

        await Assert.ThrowsAsync<DuplicateTenantException>(() =>
            registry.CreateTenantAsync("acme", "Acme Duplicate", CancellationToken.None));
    }
}
