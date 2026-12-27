using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class AbacPolicyConfiguration : IEntityTypeConfiguration<AbacPolicyEntity>
{
    public void Configure(EntityTypeBuilder<AbacPolicyEntity> entity)
    {
        entity.ToTable("abac_policies");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.Name).IsUnique();
        entity.HasIndex(e => new { e.IsEnabled, e.ResourceType, e.Action });
        entity.Property(e => e.Name).HasMaxLength(128).IsRequired();
        entity.Property(e => e.ResourceType).HasMaxLength(64).IsRequired();
        entity.Property(e => e.Action).HasMaxLength(64).IsRequired();
        entity.Property(e => e.ConditionKey).HasMaxLength(64).IsRequired();
        entity.Property(e => e.ConditionValue).HasMaxLength(256).IsRequired();
    }
}
