using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Portcullis.ControlPlane.Configurations;

public sealed class TenantSiloConfiguration : IEntityTypeConfiguration<TenantSiloEntity>
{
    public void Configure(EntityTypeBuilder<TenantSiloEntity> entity)
    {
        entity.ToTable("tenant_silos");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => new { e.TenantId, e.Service }).IsUnique();
        entity.Property(e => e.DatabaseName).HasMaxLength(128).IsRequired();
        entity.HasOne(e => e.Tenant)
            .WithMany(t => t.Silos)
            .HasForeignKey(e => e.TenantId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
