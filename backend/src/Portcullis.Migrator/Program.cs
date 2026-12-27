using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Portcullis.AuditService.Domain.Entities;
using Portcullis.AuditService.Domain.Enums;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.ControlPlane;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Entities;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;
using Portcullis.Migrator;
using Portcullis.Shared.Tenancy;

var configuration = new ConfigurationBuilder()
    .AddEnvironmentVariables()
    .Build();

bool seedDemo = args.Contains("--seed-demo", StringComparer.OrdinalIgnoreCase);

if (!seedDemo && (args.Length == 0 || !Enum.TryParse<PortcullisService>(args[0], ignoreCase: true, out _)))
{
    Console.Error.WriteLine("Usage: Portcullis.Migrator <Identity|Policy|Vault|Pam|Audit|--seed-demo>");
    return 1;
}

string? controlConn = MySqlSiloOptionsBuilder.BuildConnectionString(configuration, "portcullis_control");
if (string.IsNullOrWhiteSpace(controlConn))
{
    Console.WriteLine("Portcullis.Migrator: no MySQL env configured; dry-run.");
    return 0;
}

var executor = new MySqlSiloMigrationExecutor(configuration);
await executor.MigrateControlPlaneAsync(CancellationToken.None);

var controlOptions = new DbContextOptionsBuilder<ControlPlaneDbContext>()
    .UseMySQL(controlConn)
    .Options;

await using var controlDb = new ControlPlaneDbContext(controlOptions);
var registry = new TenantRegistryService(controlDb);

if (seedDemo)
{
    TenantEntity? tenant = await controlDb.Tenants
        .Include(t => t.Silos)
        .FirstOrDefaultAsync(t => t.Slug == "demo");

    if (tenant is null)
    {
        tenant = await registry.CreateTenantAsync("demo", "Portcullis Demo", CancellationToken.None);
        Console.WriteLine($"Provisioned demo tenant '{tenant.Slug}' ({tenant.Id}).");
    }

    var runner = new SiloMigrationRunner(registry, executor);
    foreach (PortcullisService svc in Enum.GetValues<PortcullisService>())
    {
        MigrationBatchResult res = await runner.RunAsync(svc, CancellationToken.None);
        foreach (SiloMigrationOutcome o in res.Outcomes)
        {
            Console.WriteLine($"{o.TargetDatabase}: {(o.Succeeded ? "OK" : $"FAILED ({o.ErrorMessage})")}");
        }
    }

    // Seed demo admin user in <tenantId>_portcullis_identity
    string idDbName = TenantSiloNaming.BuildDatabaseName(PortcullisService.Identity, tenant.Id);
    var idOptions = new DbContextOptionsBuilder<IdentityDbContext>();
    MySqlSiloOptionsBuilder.TryUseMySql(idOptions, configuration, idDbName);
    idOptions.UseOpenIddict();

    await using var idDb = new IdentityDbContext(idOptions.Options);
    const string demoEmail = "admin@demo.portcullis.local";
    const string demoPass = "Portcullis!Demo2026";
    const string demoTotpSecret = "JBSWY3DPEHPK3PXP"; // Standard RFC 4648 Base32 demo seed

    UserEntity? existingUser = await idDb.Users
        .FirstOrDefaultAsync(u => u.NormalizedEmail == demoEmail.ToUpperInvariant());

    if (existingUser is null)
    {
        var reg = new UserRegistrationService(idDb, new Argon2idPasswordHasher());
        existingUser = await reg.RegisterAsync(demoEmail, "Demo Admin", demoPass, CancellationToken.None);
    }

    bool hasTotp = await idDb.TotpCredentials.AnyAsync(t => t.UserId == existingUser.Id && t.IsEnabled);
    if (!hasTotp)
    {
        idDb.TotpCredentials.Add(new TotpCredentialEntity
        {
            Id = Guid.NewGuid(),
            UserId = existingUser.Id,
            SecretBase32 = demoTotpSecret,
            IsEnabled = true,
            LastUsedTimeStep = -1,
            CreatedAtUtc = DateTimeOffset.UtcNow
        });
        await idDb.SaveChangesAsync();
    }

    // Seed genesis audit entry in <tenantId>_portcullis_audit
    string auditDbName = TenantSiloNaming.BuildDatabaseName(PortcullisService.Audit, tenant.Id);
    var auditOptions = new DbContextOptionsBuilder<AuditDbContext>();
    MySqlSiloOptionsBuilder.TryUseMySql(auditOptions, configuration, auditDbName);
    await using var auditDb = new AuditDbContext(auditOptions.Options);

    if (!await auditDb.AuditLogs.AnyAsync())
    {
        string prev = new('0', 64);
        string payload = $"1|{prev}|TENANT_DEMO_PROVISIONED|{existingUser.Id}";
        string hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(payload)));
        auditDb.AuditLogs.Add(new AuditLogEntity
        {
            Id = Guid.NewGuid(),
            SequenceNumber = 1,
            OccurredAtUtc = DateTimeOffset.UtcNow,
            ActorId = existingUser.Id.ToString(),
            EventType = "TENANT_DEMO_PROVISIONED",
            TargetResource = $"tenant:{tenant.Slug}",
            Outcome = AuditOutcome.Success,
            MetadataJson = "{\"seeded\":true}",
            PrevHash = prev,
            EntryHash = hash
        });
        await auditDb.SaveChangesAsync();
    }

    Console.WriteLine($"Demo Admin seeded: {demoEmail} / {demoPass} | TOTP Secret (Base32): {demoTotpSecret}");
    return 0;
}

var targetService = Enum.Parse<PortcullisService>(args[0], ignoreCase: true);
var serviceRunner = new SiloMigrationRunner(registry, executor);
MigrationBatchResult result = await serviceRunner.RunAsync(targetService, CancellationToken.None);

foreach (SiloMigrationOutcome outcome in result.Outcomes)
{
    Console.WriteLine($"{outcome.TargetDatabase}: {(outcome.Succeeded ? "OK" : $"FAILED ({outcome.ErrorMessage})")}");
}

return result.AllSucceeded ? 0 : 2;
