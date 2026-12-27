using Portcullis.Shared.Tenancy;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Application.Services;
using Portcullis.VaultService.Infrastructure.Concurrency;
using Portcullis.VaultService.Infrastructure.Crypto;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService;

/// <summary>
/// Registers VaultService persistence, envelope encryption, key ring, and rotation services.
/// </summary>
public static class DependencyInjection
{
    public static IServiceCollection AddVaultService(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.AddDbContext<VaultDbContext>(options =>
            MySqlSiloOptionsBuilder.ConfigureSiloDbContext(
                options,
                configuration,
                PortcullisService.Vault,
                "portcullis_vault_dev"));

        services.AddControllers();
        services.AddSingleton<ITenantKeyRing, InMemoryTenantKeyRing>();
        services.AddSingleton<IEnvelopeCryptoProvider, AesGcmEnvelopeCryptoProvider>();
        services.AddSingleton<ISecretGenerator, CryptographicSecretGenerator>();
        services.AddSingleton<IRotationLockProvider, InMemoryRotationLockProvider>();
        services.AddScoped<VaultSecretService>();
        services.AddScoped<VaultRotationService>();

        return services;
    }
}
