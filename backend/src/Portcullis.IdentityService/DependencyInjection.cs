using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Infrastructure.Oidc;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;
using Portcullis.IdentityService.Infrastructure.Sessions;
using Portcullis.Shared.Tenancy;

namespace Portcullis.IdentityService;

/// <summary>
/// Registers IdentityService persistence, security, OIDC, and application services.
/// </summary>
public static class DependencyInjection
{
    public static IServiceCollection AddIdentityService(
        this IServiceCollection services,
        IConfiguration configuration,
        IHostEnvironment environment)
    {
        services.AddDbContext<IdentityDbContext>(options =>
        {
            MySqlSiloOptionsBuilder.ConfigureSiloDbContext(
                options,
                configuration,
                PortcullisService.Identity,
                "portcullis_identity_dev");
            options.UseOpenIddict();
        });

        services.AddControllers();
        services.AddAuthorization();
        services.AddPortcullisOpenIddict(environment);
        services.AddSingleton<IPasswordHasher, Argon2idPasswordHasher>();
        services.AddSingleton<ITotpGenerator, Rfc6238TotpGenerator>();
        services.AddSingleton<ISessionStore, InMemorySessionStore>();
        services.AddScoped<LoginService>();
        services.AddScoped<TotpMfaService>();
        services.AddScoped<UserRegistrationService>();
        services.AddScoped<OidcClientService>();
        services.AddScoped<WorkloadIdentityService>();

        return services;
    }
}
