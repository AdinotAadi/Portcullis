using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using MySql.Data.MySqlClient;
using Portcullis.ControlPlane;
using Portcullis.Shared.Tenancy;

namespace Portcullis.Migrator;

/// <summary>
/// Executes control-plane and per-tenant silo schema creation against a live MySQL instance.
/// </summary>
public sealed class MySqlSiloMigrationExecutor(IConfiguration configuration) : ISiloMigrationExecutor
{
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
