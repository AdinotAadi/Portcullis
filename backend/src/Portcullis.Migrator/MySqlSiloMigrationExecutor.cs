using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using MySql.Data.MySqlClient;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.ControlPlane;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.PamProxyService.Infrastructure.Persistence;
using Portcullis.PolicyService.Infrastructure.Persistence;
using Portcullis.Shared.Tenancy;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.Migrator;

/// <summary>
/// Executes control-plane and per-tenant silo schema creation against a live MySQL instance.
/// </summary>
public sealed class MySqlSiloMigrationExecutor(IConfiguration configuration) : ISiloMigrationExecutor
{
    private const string CreateTenantKeksSql = """
        CREATE TABLE IF NOT EXISTS `tenant_keks` (
            `Version` int NOT NULL,
            `WrappedKey` varbinary(32) NOT NULL,
            `Nonce` varbinary(12) NOT NULL,
            `Tag` varbinary(16) NOT NULL,
            `CreatedAtUtc` datetime(6) NOT NULL,
            PRIMARY KEY (`Version`)
        );
        """;

    public async Task MigrateControlPlaneAsync(CancellationToken ct)
    {
        await EnsureDatabaseExistsAsync("portcullis_control", ct);

        var optionsBuilder = new DbContextOptionsBuilder<ControlPlaneDbContext>();
        if (!MySqlSiloOptionsBuilder.TryUseMySql(optionsBuilder, configuration, "portcullis_control"))
        {
            throw new InvalidOperationException("MySQL connection settings are not configured.");
        }

        await using var db = new ControlPlaneDbContext(optionsBuilder.Options);
        await db.Database.EnsureCreatedAsync(ct);
    }

    public async Task MigrateSiloAsync(TenantSiloContext silo, CancellationToken ct)
    {
        await EnsureDatabaseExistsAsync(silo.DatabaseName, ct);

        switch (silo.Service)
        {
            case PortcullisService.Identity:
            {
                var b = new DbContextOptionsBuilder<IdentityDbContext>();
                MySqlSiloOptionsBuilder.TryUseMySql(b, configuration, silo.DatabaseName);
                b.UseOpenIddict();
                await using var db = new IdentityDbContext(b.Options);
                await db.Database.EnsureCreatedAsync(ct);
                break;
            }
            case PortcullisService.Policy:
            {
                var b = new DbContextOptionsBuilder<PolicyDbContext>();
                MySqlSiloOptionsBuilder.TryUseMySql(b, configuration, silo.DatabaseName);
                await using var db = new PolicyDbContext(b.Options);
                await db.Database.EnsureCreatedAsync(ct);
                break;
            }
            case PortcullisService.Vault:
            {
                var b = new DbContextOptionsBuilder<VaultDbContext>();
                MySqlSiloOptionsBuilder.TryUseMySql(b, configuration, silo.DatabaseName);
                await using var db = new VaultDbContext(b.Options);
                await db.Database.EnsureCreatedAsync(ct);
                // EnsureCreated adds no table to a database that already has tables.
                await db.Database.ExecuteSqlRawAsync(CreateTenantKeksSql, ct);
                break;
            }
            case PortcullisService.Pam:
            {
                var b = new DbContextOptionsBuilder<PamDbContext>();
                MySqlSiloOptionsBuilder.TryUseMySql(b, configuration, silo.DatabaseName);
                await using var db = new PamDbContext(b.Options);
                await db.Database.EnsureCreatedAsync(ct);
                break;
            }
            case PortcullisService.Audit:
            {
                var b = new DbContextOptionsBuilder<AuditDbContext>();
                MySqlSiloOptionsBuilder.TryUseMySql(b, configuration, silo.DatabaseName);
                await using var db = new AuditDbContext(b.Options);
                await db.Database.EnsureCreatedAsync(ct);
                break;
            }
        }
    }

    private async Task EnsureDatabaseExistsAsync(string databaseName, CancellationToken ct)
    {
        string? serverConn = MySqlSiloOptionsBuilder.BuildConnectionString(configuration, "mysql");
        if (string.IsNullOrWhiteSpace(serverConn))
        {
            throw new InvalidOperationException("MySQL connection settings are not configured.");
        }

        await using var conn = new MySqlConnection(serverConn);
        await conn.OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = $"CREATE DATABASE IF NOT EXISTS `{databaseName.Replace("`", "``")}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;";
        await cmd.ExecuteNonQueryAsync(ct);
    }
}
