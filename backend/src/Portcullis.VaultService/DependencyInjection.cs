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
        AddKeyRing(services, configuration);
        services.AddSingleton<IEnvelopeCryptoProvider, AesGcmEnvelopeCryptoProvider>();
        services.AddSingleton<ISecretGenerator, CryptographicSecretGenerator>();
        services.AddSingleton<IRotationLockProvider, InMemoryRotationLockProvider>();
        services.AddScoped<VaultSecretService>();
        services.AddScoped<VaultRotationService>();

        return services;
    }

    // A database without a master key would lose every key at restart, so startup fails.
    private static void AddKeyRing(IServiceCollection services, IConfiguration configuration)
    {
        string? masterKey = configuration[VaultMasterKey.SettingName];
        if (!string.IsNullOrWhiteSpace(masterKey))
        {
            services.AddSingleton(VaultMasterKey.FromBase64(masterKey));
            services.AddScoped<ITenantKeyRing, DatabaseTenantKeyRing>();
            return;
        }

        if (MySqlSiloOptionsBuilder.BuildConnectionString(configuration, "portcullis_control") is not null)
        {
            throw new InvalidOperationException($"{VaultMasterKey.SettingName} is required when MySQL is configured.");
        }

        services.AddSingleton<ITenantKeyRing, InMemoryTenantKeyRing>();
    }
}
