using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class ScimGroupConfiguration : IEntityTypeConfiguration<ScimGroupEntity>
{
    public void Configure(EntityTypeBuilder<ScimGroupEntity> entity)
    {
        entity.ToTable("scim_groups");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.ExternalId).IsUnique();
        entity.HasIndex(e => e.DisplayName).IsUnique();
        entity.Property(e => e.ExternalId).HasMaxLength(128).IsRequired();
        entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
    }
}
