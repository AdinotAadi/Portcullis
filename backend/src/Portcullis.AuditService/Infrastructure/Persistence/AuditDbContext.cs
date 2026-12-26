using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Domain.Entities;

namespace Portcullis.AuditService.Infrastructure.Persistence;

/// <summary>
/// Per-tenant silo DbContext (&lt;tenantId&gt;_portcullis_audit) with append-only hash-chained audit logs.
/// </summary>
public sealed class AuditDbContext(DbContextOptions<AuditDbContext> options) : DbContext(options)
{
    public DbSet<AuditLogEntity> AuditLogs => Set<AuditLogEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<AuditLogEntity>(entity =>
        {
            entity.ToTable("audit_logs");
            entity.HasKey(e => e.Id);

            entity.HasIndex(e => e.SequenceNumber).IsUnique();
            entity.HasIndex(e => e.EntryHash).IsUnique();
            entity.HasIndex(e => e.OccurredAtUtc);
            entity.HasIndex(e => e.ActorId);
            entity.HasIndex(e => new { e.EventType, e.OccurredAtUtc });

            entity.Property(e => e.ActorId).HasMaxLength(128).IsRequired();
            entity.Property(e => e.DelegatorId).HasMaxLength(128);
            entity.Property(e => e.EventType).HasMaxLength(64).IsRequired();
            entity.Property(e => e.TargetResource).HasMaxLength(256).IsRequired();
            entity.Property(e => e.MetadataJson).IsRequired();
            entity.Property(e => e.PrevHash).HasMaxLength(64).IsRequired();
            entity.Property(e => e.EntryHash).HasMaxLength(64).IsRequired();
        });
    }
}
