using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.IdentityService.Domain.Entities;

namespace Portcullis.IdentityService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the delegation_grants table.
/// </summary>
public sealed class DelegationGrantConfiguration : IEntityTypeConfiguration<DelegationGrantEntity>
{
    public void Configure(EntityTypeBuilder<DelegationGrantEntity> builder)
    {
        builder.ToTable("delegation_grants");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.SubjectUserId).IsRequired();
        builder.Property(x => x.ActorWorkloadId).IsRequired();
        builder.Property(x => x.ActorSpiffeId).IsRequired().HasMaxLength(256);
        builder.Property(x => x.EffectiveScopesCsv).IsRequired().HasMaxLength(1024);
        builder.Property(x => x.HitlApproved).IsRequired();
        builder.Property(x => x.ExpiresAtUtc).IsRequired();
        builder.Property(x => x.CreatedAtUtc).IsRequired();

        builder.HasIndex(x => new { x.SubjectUserId, x.ActorWorkloadId });
        builder.HasIndex(x => x.ExpiresAtUtc);
    }
}
