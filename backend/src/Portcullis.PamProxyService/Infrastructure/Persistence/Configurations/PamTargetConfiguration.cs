using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PamProxyService.Domain.Entities;

namespace Portcullis.PamProxyService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the pam_targets table.
/// </summary>
public sealed class PamTargetConfiguration : IEntityTypeConfiguration<PamTargetEntity>
{
    public void Configure(EntityTypeBuilder<PamTargetEntity> builder)
    {
        builder.ToTable("pam_targets");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.Name).IsRequired().HasMaxLength(128);
        builder.Property(x => x.TargetType).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.Description).HasMaxLength(512);
        builder.Property(x => x.Host).HasMaxLength(253);
        builder.Property(x => x.Account).HasMaxLength(128);
        builder.Property(x => x.ConfigJson).IsRequired().HasColumnType("json");
        builder.Property(x => x.Version).IsConcurrencyToken();

        builder.HasIndex(x => x.Name).IsUnique();
        builder.HasIndex(x => new { x.IsEnabled, x.TargetType, x.Name });
    }
}
