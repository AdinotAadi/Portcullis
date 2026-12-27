using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PamProxyService.Domain.Entities;

namespace Portcullis.PamProxyService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the pam_sessions table.
/// </summary>
public sealed class PamSessionConfiguration : IEntityTypeConfiguration<PamSessionEntity>
{
    public void Configure(EntityTypeBuilder<PamSessionEntity> builder)
    {
        builder.ToTable("pam_sessions");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.JitRequestId).IsRequired();
        builder.Property(x => x.UserId).IsRequired();
        builder.Property(x => x.TargetType).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.TargetResource).IsRequired().HasMaxLength(256);
        builder.Property(x => x.StartedAtUtc).IsRequired();
        builder.Property(x => x.TerminationReason).HasMaxLength(64);
        builder.Property(x => x.RecordingHashSha256).HasMaxLength(64);

        builder.HasIndex(x => x.JitRequestId);
        builder.HasIndex(x => new { x.UserId, x.StartedAtUtc });
    }
}
