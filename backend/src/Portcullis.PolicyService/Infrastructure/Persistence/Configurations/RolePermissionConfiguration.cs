using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class RolePermissionConfiguration : IEntityTypeConfiguration<RolePermissionEntity>
{
    public void Configure(EntityTypeBuilder<RolePermissionEntity> entity)
    {
        entity.ToTable("role_permissions");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => new { e.RoleId, e.ResourceType, e.Action }).IsUnique();
        entity.Property(e => e.ResourceType).HasMaxLength(64).IsRequired();
        entity.Property(e => e.Action).HasMaxLength(64).IsRequired();
        entity.HasOne<RoleEntity>()
            .WithMany()
            .HasForeignKey(e => e.RoleId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
