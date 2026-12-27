using Microsoft.EntityFrameworkCore;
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

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.UseOpenIddict();

        modelBuilder.Entity<UserEntity>(entity =>
        {
            entity.ToTable("users");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.NormalizedEmail).IsUnique();
            entity.Property(e => e.Email).HasMaxLength(256).IsRequired();
            entity.Property(e => e.NormalizedEmail).HasMaxLength(256).IsRequired();
            entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
            entity.Property(e => e.PasswordHash).HasMaxLength(256).IsRequired();
        });

        modelBuilder.Entity<TotpCredentialEntity>(entity =>
        {
            entity.ToTable("totp_credentials");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.UserId).IsUnique();
            entity.Property(e => e.SecretBase32).HasMaxLength(128).IsRequired();
            entity.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<WebAuthnCredentialEntity>(entity =>
        {
            entity.ToTable("webauthn_credentials");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.CredentialId).IsUnique();
            entity.HasIndex(e => e.UserId);
            entity.Property(e => e.CredentialId).HasMaxLength(512).IsRequired();
            entity.Property(e => e.PublicKeySpkiBase64).HasMaxLength(1024).IsRequired();
            entity.Property(e => e.RpId).HasMaxLength(253).IsRequired();
            entity.Property(e => e.DeviceName).HasMaxLength(128).IsRequired();
            entity.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }
}
