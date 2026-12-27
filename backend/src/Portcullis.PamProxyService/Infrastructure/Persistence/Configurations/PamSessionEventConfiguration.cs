using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PamProxyService.Domain.Entities;

namespace Portcullis.PamProxyService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the pam_session_events table.
/// </summary>
public sealed class PamSessionEventConfiguration : IEntityTypeConfiguration<PamSessionEventEntity>
{
    public void Configure(EntityTypeBuilder<PamSessionEventEntity> builder)
    {
        builder.ToTable("pam_session_events");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.SessionId).IsRequired();
        builder.Property(x => x.SequenceNumber).IsRequired();
        builder.Property(x => x.TimestampUtc).IsRequired();
        builder.Property(x => x.EventType).HasConversion<string>().HasMaxLength(32).IsRequired();
        builder.Property(x => x.PayloadText).IsRequired();

        builder.HasIndex(x => new { x.SessionId, x.SequenceNumber }).IsUnique();
    }
}
