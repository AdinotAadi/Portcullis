using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.VaultService.Domain.Entities;

namespace Portcullis.VaultService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the vault_secrets table.
/// </summary>
public sealed class VaultSecretConfiguration : IEntityTypeConfiguration<VaultSecretEntity>
{
    public void Configure(EntityTypeBuilder<VaultSecretEntity> builder)
    {
        builder.ToTable("vault_secrets");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.Name).IsRequired().HasMaxLength(128);
        builder.HasIndex(x => x.Name).IsUnique();

        builder.Property(x => x.TargetType)
            .HasConversion<string>()
            .HasMaxLength(32)
            .IsRequired();

        builder.Property(x => x.EncryptedPayload).IsRequired();
        builder.Property(x => x.PayloadNonce).IsRequired();
        builder.Property(x => x.PayloadTag).IsRequired();
        builder.Property(x => x.EncryptedDek).IsRequired();
        builder.Property(x => x.DekNonce).IsRequired();
        builder.Property(x => x.DekTag).IsRequired();

        builder.Property(x => x.KeyVersion).IsRequired();
        builder.HasIndex(x => x.KeyVersion);

        builder.Property(x => x.SecretVersion).IsRequired();
        builder.HasIndex(x => x.NextRotationAtUtc);
        builder.Property(x => x.UpdatedAtUtc).IsRequired();
    }
}
