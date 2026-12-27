using Microsoft.EntityFrameworkCore;
using OpenIddict.EntityFrameworkCore.Models;
using Portcullis.IdentityService.Domain.Entities;

namespace Portcullis.IdentityService.Infrastructure.Persistence;

/// <summary>
/// Per-tenant silo DbContext (&lt;tenantId&gt;_portcullis_identity) with clean unprefixed table names.
/// </summary>
public sealed class IdentityDbContext(DbContextOptions<IdentityDbContext> options) : DbContext(options)
{
    public DbSet<UserEntity> Users => Set<UserEntity>();
    public DbSet<TotpCredentialEntity> TotpCredentials => Set<TotpCredentialEntity>();
    public DbSet<WebAuthnCredentialEntity> WebAuthnCredentials => Set<WebAuthnCredentialEntity>();
    public DbSet<NonHumanIdentityEntity> NonHumanIdentities => Set<NonHumanIdentityEntity>();
    public DbSet<DelegationGrantEntity> DelegationGrants => Set<DelegationGrantEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.UseOpenIddict();
        modelBuilder.Entity<OpenIddictEntityFrameworkCoreApplication>(b => b.Property(x => x.Id).HasMaxLength(128));
        modelBuilder.Entity<OpenIddictEntityFrameworkCoreAuthorization>(b =>
        {
            b.Property(x => x.Id).HasMaxLength(128);
            b.Property(x => x.Subject).HasMaxLength(191);
        });
        modelBuilder.Entity<OpenIddictEntityFrameworkCoreToken>(b =>
        {
            b.Property(x => x.Id).HasMaxLength(128);
            b.Property(x => x.Subject).HasMaxLength(191);
        });
        modelBuilder.Entity<OpenIddictEntityFrameworkCoreScope>(b => b.Property(x => x.Id).HasMaxLength(128));
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(IdentityDbContext).Assembly);
    }
}
