using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Domain.Entities;

namespace Portcullis.VaultService.Infrastructure.Persistence;

/// <summary>
/// Per-tenant silo DbContext (&lt;tenantId&gt;_portcullis_vault) with clean unprefixed vault tables.
/// </summary>
public sealed class VaultDbContext(DbContextOptions<VaultDbContext> options) : DbContext(options)
{
    public DbSet<VaultSecretEntity> VaultSecrets => Set<VaultSecretEntity>();
    public DbSet<TenantKekEntity> TenantKeks => Set<TenantKekEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(VaultDbContext).Assembly);
    }
}
