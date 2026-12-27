using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Infrastructure.Audit;
using Portcullis.PamProxyService.Infrastructure.Persistence;
using Portcullis.PamProxyService.Infrastructure.Proxy;
using Portcullis.PamProxyService.Infrastructure.Vault;
using Portcullis.Shared.Tenancy;

namespace Portcullis.PamProxyService;

/// <summary>
/// Registers PamProxyService persistence, JIT workflow, proxy adapters, and session recording services.
/// </summary>
public static class DependencyInjection
{
    public static IServiceCollection AddPamProxyService(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.AddDbContext<PamDbContext>(options =>
            MySqlSiloOptionsBuilder.ConfigureSiloDbContext(
                options,
                configuration,
                PortcullisService.Pam,
                "portcullis_pam_dev"));

        services.AddControllers();
        services.AddSingleton<IJitAuditEmitter, InMemoryJitAuditEmitter>();
        services.AddSingleton<IVaultSecretReader, InMemoryVaultSecretReader>();
        services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.Ssh));
        services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.Database));
        services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.Cloud));
        services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.WebApp));
        services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.CustomApi));
        services.AddHttpClient<IVaultSecretCatalog, HttpVaultSecretCatalog>(client =>
        {
            client.BaseAddress = new Uri(configuration["PORTCULLIS_VAULT_URL"] ?? "http://127.0.0.1:5003");
            client.Timeout = TimeSpan.FromSeconds(5);
        });
        services.AddScoped<PamTargetService>();
        services.AddScoped<JitAccessService>();
        services.AddScoped<PamSessionService>();

        return services;
    }
}
