using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Portcullis.ControlPlane;
using Portcullis.Migrator;
using Portcullis.Shared.Tenancy;

if (args.Length == 0 || !Enum.TryParse<PortcullisService>(args[0], ignoreCase: true, out var service))
{
    Console.Error.WriteLine("Usage: Portcullis.Migrator <Identity|Policy|Vault|Pam|Audit>");
    return 1;
}

var configuration = new ConfigurationBuilder()
    .AddEnvironmentVariables()
    .Build();

string? controlConn = MySqlSiloOptionsBuilder.BuildConnectionString(configuration, "portcullis_control");
if (string.IsNullOrWhiteSpace(controlConn))
{
    Console.WriteLine($"Portcullis.Migrator initialized for service '{service}' (no MySQL env configured; dry-run).");
    return 0;
}

var executor = new MySqlSiloMigrationExecutor(configuration);
await executor.MigrateControlPlaneAsync(CancellationToken.None);

var controlOptions = new DbContextOptionsBuilder<ControlPlaneDbContext>()
    .UseMySQL(controlConn)
    .Options;

await using var controlDb = new ControlPlaneDbContext(controlOptions);
var registry = new TenantRegistryService(controlDb);
var runner = new SiloMigrationRunner(registry, executor);
MigrationBatchResult result = await runner.RunAsync(service, CancellationToken.None);

foreach (SiloMigrationOutcome outcome in result.Outcomes)
{
    Console.WriteLine($"{outcome.TargetDatabase}: {(outcome.Succeeded ? "OK" : $"FAILED ({outcome.ErrorMessage})")}");
}

return result.AllSucceeded ? 0 : 2;
