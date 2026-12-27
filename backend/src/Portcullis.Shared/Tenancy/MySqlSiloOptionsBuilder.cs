using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using MySql.Data.MySqlClient;

namespace Portcullis.Shared.Tenancy;

/// <summary>
/// Builds per-silo MySQL connection strings from environment/configuration, falling back to null when unconfigured.
/// </summary>
public static class MySqlSiloOptionsBuilder
{
    public static string? BuildConnectionString(IConfiguration configuration, string databaseName)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(databaseName);

        string? explicitConn = configuration.GetConnectionString("MySql");
        if (!string.IsNullOrWhiteSpace(explicitConn))
        {
            return $"{explicitConn.TrimEnd(';')};Database={databaseName};";
        }

        string? host = Environment.GetEnvironmentVariable("PORTCULLIS_MYSQL_HOST");
        if (string.IsNullOrWhiteSpace(host))
        {
            return null;
        }

        string port = Environment.GetEnvironmentVariable("PORTCULLIS_MYSQL_PORT") ?? "3306";
        string user = Environment.GetEnvironmentVariable("PORTCULLIS_MYSQL_USER") ?? "root";
        string password = Environment.GetEnvironmentVariable("PORTCULLIS_MYSQL_PASSWORD") ?? string.Empty;

        return $"Server={host};Port={port};Database={databaseName};User={user};Password={password};SslMode=Preferred;";
    }

    public static bool TryUseMySql(
        DbContextOptionsBuilder options,
        IConfiguration configuration,
        string databaseName)
    {
        string? conn = BuildConnectionString(configuration, databaseName);
        if (string.IsNullOrWhiteSpace(conn))
        {
            return false;
        }

        options.UseMySQL(conn);
        return true;
    }

    public static string? ResolveDefaultSiloDatabase(IConfiguration configuration, PortcullisService service, string tenantSlug = "demo")
    {
        string? controlConn = BuildConnectionString(configuration, "portcullis_control");
        if (string.IsNullOrWhiteSpace(controlConn))
        {
            return null;
        }

        using var conn = new MySqlConnection(controlConn);
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = @"
            SELECT ts.DatabaseName
            FROM tenant_silos ts
            INNER JOIN tenants t ON t.Id = ts.TenantId
            WHERE t.Slug = @slug AND ts.Service = @service
            LIMIT 1;";
        cmd.Parameters.AddWithValue("@slug", tenantSlug);
        cmd.Parameters.AddWithValue("@service", service.ToString());
        return cmd.ExecuteScalar() as string;
    }

    public static Guid? ResolveTenantId(IConfiguration configuration, string tenantSlug = "demo")
    {
        string? controlConn = BuildConnectionString(configuration, "portcullis_control");
        if (string.IsNullOrWhiteSpace(controlConn))
        {
            return null;
        }

        using var conn = new MySqlConnection(controlConn);
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT Id FROM tenants WHERE Slug = @slug LIMIT 1;";
        cmd.Parameters.AddWithValue("@slug", tenantSlug);
        object? raw = cmd.ExecuteScalar();
        if (raw is null || raw == DBNull.Value)
        {
            return null;
        }

        if (raw is Guid g)
        {
            return g;
        }

        if (raw is byte[] bytes && bytes.Length == 16)
        {
            return new Guid(bytes);
        }

        return Guid.TryParse(raw.ToString(), out Guid parsed) ? parsed : null;
    }

    public static void ConfigureSiloDbContext(
        DbContextOptionsBuilder options,
        IConfiguration configuration,
        PortcullisService service,
        string inMemoryFallbackName)
    {
        string? dbName = ResolveDefaultSiloDatabase(configuration, service);
        if (!string.IsNullOrWhiteSpace(dbName) && TryUseMySql(options, configuration, dbName))
        {
            return;
        }

        options.UseInMemoryDatabase(inMemoryFallbackName);
    }
}
