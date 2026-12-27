using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Portcullis.ControlPlane.Configurations;

public sealed class TenantConfiguration : IEntityTypeConfiguration<TenantEntity>
{
    public void Configure(EntityTypeBuilder<TenantEntity> entity)
    {
        entity.ToTable("tenants");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.Slug).IsUnique();
        entity.Property(e => e.Slug).HasMaxLength(32).IsRequired();
        entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
    }
}
