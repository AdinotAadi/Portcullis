using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class RoleAssignmentConfiguration : IEntityTypeConfiguration<RoleAssignmentEntity>
{
    public void Configure(EntityTypeBuilder<RoleAssignmentEntity> entity)
    {
        entity.ToTable("role_assignments");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => new { e.SubjectId, e.RoleId }).IsUnique();
        entity.HasIndex(e => e.ExpiresAtUtc);
        entity.Property(e => e.SubjectId).HasMaxLength(128).IsRequired();
        entity.HasOne<RoleEntity>()
            .WithMany()
            .HasForeignKey(e => e.RoleId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
