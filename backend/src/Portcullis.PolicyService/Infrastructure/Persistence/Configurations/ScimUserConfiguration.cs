using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class ScimUserConfiguration : IEntityTypeConfiguration<ScimUserEntity>
{
    public void Configure(EntityTypeBuilder<ScimUserEntity> entity)
    {
        entity.ToTable("scim_users");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.ExternalId).IsUnique();
        entity.HasIndex(e => e.UserName).IsUnique();
        entity.HasIndex(e => e.Department);
        entity.Property(e => e.ExternalId).HasMaxLength(128).IsRequired();
        entity.Property(e => e.UserName).HasMaxLength(256).IsRequired();
        entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
        entity.Property(e => e.Department).HasMaxLength(64).IsRequired();
    }
}
