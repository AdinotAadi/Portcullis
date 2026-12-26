using Microsoft.EntityFrameworkCore;
using Portcullis.ControlPlane;
using Portcullis.Migrator;
using Portcullis.Shared.Tenancy;

namespace Portcullis.ControlPlane.Tests;

public sealed class SiloMigrationRunnerTests
{
    private sealed class FakeMigrationExecutor(HashSet<string>? failingDatabases = null) : ISiloMigrationExecutor
    {
        public List<string> ExecutedOrder { get; } = [];

        public Task MigrateControlPlaneAsync(CancellationToken ct)
        {
            ExecutedOrder.Add("portcullis_control");
            if (failingDatabases?.Contains("portcullis_control") == true)
            {
                throw new InvalidOperationException("Control-plane connection failed.");
            }
            return Task.CompletedTask;
        }

        public Task MigrateSiloAsync(TenantSiloContext silo, CancellationToken ct)
        {
            ExecutedOrder.Add(silo.DatabaseName);
            if (failingDatabases?.Contains(silo.DatabaseName) == true)
            {
                throw new InvalidOperationException($"Migration failed for {silo.DatabaseName}");
            }
            return Task.CompletedTask;
        }
    }

    private static ControlPlaneDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<ControlPlaneDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new ControlPlaneDbContext(options);
    }

    [Fact]
    public async Task RunAsync_MigratesControlPlaneFirstThenActiveSilosOnly()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);

        var acme = await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);
        var suspended = await registry.CreateTenantAsync("globex", "Globex Inc", CancellationToken.None);
        await registry.SuspendTenantAsync(suspended.Id, CancellationToken.None);

        var executor = new FakeMigrationExecutor();
        var runner = new SiloMigrationRunner(registry, executor);

        var result = await runner.RunAsync(PortcullisService.Identity, CancellationToken.None);

        Assert.True(result.AllSucceeded);
        Assert.Equal(2, result.Outcomes.Count);
        Assert.Equal("portcullis_control", executor.ExecutedOrder[0]);
        Assert.Equal(TenantSiloNaming.BuildDatabaseName(PortcullisService.Identity, acme.Id), executor.ExecutedOrder[1]);
    }

    [Fact]
    public async Task RunAsync_WhenOneSiloFails_ContinuesOthersAndReportsPartialFailure()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);

        var t1 = await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);
        var t2 = await registry.CreateTenantAsync("initech", "Initech", CancellationToken.None);
        var failingDb = TenantSiloNaming.BuildDatabaseName(PortcullisService.Identity, t1.Id);

        var executor = new FakeMigrationExecutor([failingDb]);
        var runner = new SiloMigrationRunner(registry, executor);

        var result = await runner.RunAsync(PortcullisService.Identity, CancellationToken.None);

        Assert.False(result.AllSucceeded);
        Assert.Equal(3, result.Outcomes.Count);
        Assert.Contains(result.Outcomes, o => o.TargetDatabase == failingDb && !o.Succeeded);
        Assert.Contains(result.Outcomes, o => o.TargetDatabase == TenantSiloNaming.BuildDatabaseName(PortcullisService.Identity, t2.Id) && o.Succeeded);
    }

    [Fact]
    public async Task RunAsync_WhenControlPlaneFails_AbortsBeforeSilos()
    {
        await using var db = CreateDb();
        var registry = new TenantRegistryService(db);
        await registry.CreateTenantAsync("acme", "Acme Corp", CancellationToken.None);

        var executor = new FakeMigrationExecutor(["portcullis_control"]);
        var runner = new SiloMigrationRunner(registry, executor);

        var result = await runner.RunAsync(PortcullisService.Identity, CancellationToken.None);

        Assert.False(result.AllSucceeded);
        Assert.Single(result.Outcomes);
        Assert.Equal("portcullis_control", result.Outcomes[0].TargetDatabase);
    }
}
