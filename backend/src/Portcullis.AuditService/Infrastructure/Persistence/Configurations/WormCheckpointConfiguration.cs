using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.AuditService.Domain.Entities;

namespace Portcullis.AuditService.Infrastructure.Persistence.Configurations;

/// <summary>
/// EF Core configuration for the worm_checkpoints table.
/// </summary>
public sealed class WormCheckpointConfiguration : IEntityTypeConfiguration<WormCheckpointEntity>
{
    public void Configure(EntityTypeBuilder<WormCheckpointEntity> builder)
    {
        builder.ToTable("worm_checkpoints");
        builder.HasKey(x => x.Id);

        builder.Property(x => x.LastReplicatedSequence).IsRequired();
        builder.Property(x => x.LastReplicatedEntryHash).IsRequired().HasMaxLength(64);
        builder.Property(x => x.SinkObjectKey).IsRequired().HasMaxLength(256);
        builder.Property(x => x.ReplicatedAtUtc).IsRequired();

        builder.HasIndex(x => x.LastReplicatedSequence);
    }
}
