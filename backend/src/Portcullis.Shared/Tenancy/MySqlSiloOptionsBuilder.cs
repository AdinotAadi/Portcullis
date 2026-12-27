using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;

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
}
