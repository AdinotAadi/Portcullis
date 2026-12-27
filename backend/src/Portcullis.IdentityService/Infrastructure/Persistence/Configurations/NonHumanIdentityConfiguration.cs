using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.IdentityService.Domain.Entities;

namespace Portcullis.IdentityService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the non_human_identities table.
/// </summary>
public sealed class NonHumanIdentityConfiguration : IEntityTypeConfiguration<NonHumanIdentityEntity>
{
    public void Configure(EntityTypeBuilder<NonHumanIdentityEntity> builder)
    {
        builder.ToTable("non_human_identities");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.Name).IsRequired().HasMaxLength(64);
        builder.HasIndex(x => x.Name).IsUnique();

        builder.Property(x => x.Kind).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.SpiffeId).IsRequired().HasMaxLength(256);
        builder.HasIndex(x => x.SpiffeId).IsUnique();

        builder.Property(x => x.CredentialType).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.ScopeCeilingCsv).IsRequired().HasMaxLength(1024);
        builder.Property(x => x.IsActive).IsRequired();
        builder.Property(x => x.CreatedAtUtc).IsRequired();
    }
}
