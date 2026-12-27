using Portcullis.AuditService.Application.Interfaces;
using Portcullis.AuditService.Application.Services;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Worm;
using Portcullis.Shared.Tenancy;

namespace Portcullis.AuditService;

/// <summary>
/// Registers AuditService persistence, WORM sink, and replication services.
/// </summary>
public static class DependencyInjection
{
    public static IServiceCollection AddAuditService(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.AddDbContext<AuditDbContext>(options =>
            MySqlSiloOptionsBuilder.ConfigureSiloDbContext(
                options,
                configuration,
                PortcullisService.Audit,
                "portcullis_audit_dev"));

        services.AddControllers();
        services.AddSingleton<IWormAuditSink, InMemoryWormAuditSink>();
        services.AddScoped<WormAuditReplicationService>();

        return services;
    }
}
