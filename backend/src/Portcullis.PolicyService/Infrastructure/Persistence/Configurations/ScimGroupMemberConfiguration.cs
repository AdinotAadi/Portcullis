using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class ScimGroupMemberConfiguration : IEntityTypeConfiguration<ScimGroupMemberEntity>
{
    public void Configure(EntityTypeBuilder<ScimGroupMemberEntity> entity)
    {
        entity.ToTable("scim_group_members");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => new { e.GroupId, e.UserId }).IsUnique();
        entity.HasOne<ScimGroupEntity>()
            .WithMany()
            .HasForeignKey(e => e.GroupId)
            .OnDelete(DeleteBehavior.Cascade);
        entity.HasOne<ScimUserEntity>()
            .WithMany()
            .HasForeignKey(e => e.UserId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
