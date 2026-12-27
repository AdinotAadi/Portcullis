using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PamProxyService.Domain.Entities;

namespace Portcullis.PamProxyService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the jit_access_requests table.
/// </summary>
public sealed class JitAccessRequestConfiguration : IEntityTypeConfiguration<JitAccessRequestEntity>
{
    public void Configure(EntityTypeBuilder<JitAccessRequestEntity> builder)
    {
        builder.ToTable("jit_access_requests");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.RequesterId).IsRequired();
        builder.Property(x => x.TargetType).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.TargetResource).IsRequired().HasMaxLength(256);
        builder.Property(x => x.VaultSecretId).IsRequired();
        builder.Property(x => x.Justification).IsRequired().HasMaxLength(512);
        builder.Property(x => x.Status).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.RequestedDurationMinutes).IsRequired();
        builder.Property(x => x.IsBreakGlass).IsRequired();
        builder.Property(x => x.CreatedAtUtc).IsRequired();

        builder.HasIndex(x => new { x.RequesterId, x.Status });
        builder.HasIndex(x => new { x.Status, x.ExpiresAtUtc });
    }
}
