using Portcullis.PolicyService.Application.Interfaces;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Infrastructure.Persistence;
using Portcullis.Shared.Tenancy;

namespace Portcullis.PolicyService;

/// <summary>
/// Registers PolicyService persistence, AuthZEN PDP, and SCIM 2.0 services.
/// </summary>
public static class DependencyInjection
{
    public static IServiceCollection AddPolicyService(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.AddDbContext<PolicyDbContext>(options =>
            MySqlSiloOptionsBuilder.ConfigureSiloDbContext(
                options,
                configuration,
                PortcullisService.Policy,
                "portcullis_policy_dev"));

        services.AddControllers();
        services.AddScoped<IPolicyDecisionPoint, PolicyDecisionService>();
        services.AddScoped<ScimProvisioningService>();

        return services;
    }
}
