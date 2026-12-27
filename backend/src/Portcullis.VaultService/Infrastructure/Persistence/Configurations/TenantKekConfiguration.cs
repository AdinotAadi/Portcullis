using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.VaultService.Domain.Entities;

namespace Portcullis.VaultService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the tenant_keks table. The primary key serves both query paths.
/// </summary>
public sealed class TenantKekConfiguration : IEntityTypeConfiguration<TenantKekEntity>
{
    public void Configure(EntityTypeBuilder<TenantKekEntity> builder)
    {
        builder.ToTable("tenant_keks");
        builder.HasKey(x => x.Version);

        builder.Property(x => x.Version).ValueGeneratedNever();
        builder.Property(x => x.WrappedKey).IsRequired().HasMaxLength(32);
        builder.Property(x => x.Nonce).IsRequired().HasMaxLength(12);
        builder.Property(x => x.Tag).IsRequired().HasMaxLength(16);
        builder.Property(x => x.CreatedAtUtc).IsRequired();
    }
}
