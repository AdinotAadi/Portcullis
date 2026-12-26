using Portcullis.ControlPlane;
using Portcullis.Shared.Tenancy;

namespace Portcullis.Migrator;

public interface ISiloMigrationExecutor
{
    Task MigrateControlPlaneAsync(CancellationToken ct);
    Task MigrateSiloAsync(TenantSiloContext silo, CancellationToken ct);
}

public sealed record SiloMigrationOutcome(string TargetDatabase, bool Succeeded, string? ErrorMessage = null);

public sealed record MigrationBatchResult(IReadOnlyList<SiloMigrationOutcome> Outcomes)
{
    public bool AllSucceeded => Outcomes.All(o => o.Succeeded);
}

public sealed class SiloMigrationRunner(TenantRegistryService registry, ISiloMigrationExecutor executor)
{
    /// <summary>
    /// Migrates the control-plane database first, then fans out across all active tenant silos for the target service.
    /// </summary>
    public async Task<MigrationBatchResult> RunAsync(PortcullisService service, CancellationToken ct)
    {
        var outcomes = new List<SiloMigrationOutcome>();

        try
        {
            await executor.MigrateControlPlaneAsync(ct);
            outcomes.Add(new SiloMigrationOutcome("portcullis_control", true));
        }
        catch (Exception ex)
        {
            outcomes.Add(new SiloMigrationOutcome("portcullis_control", false, ex.Message));
            return new MigrationBatchResult(outcomes);
        }

        var silos = await registry.ListActiveSilosAsync(service, ct);
        foreach (var silo in silos)
        {
            try
            {
                await executor.MigrateSiloAsync(silo, ct);
                outcomes.Add(new SiloMigrationOutcome(silo.DatabaseName, true));
            }
            catch (Exception ex)
            {
                outcomes.Add(new SiloMigrationOutcome(silo.DatabaseName, false, ex.Message));
            }
        }

        return new MigrationBatchResult(outcomes);
    }
}
