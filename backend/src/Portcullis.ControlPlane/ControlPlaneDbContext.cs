using Microsoft.EntityFrameworkCore;
using Portcullis.Shared.Tenancy;

namespace Portcullis.ControlPlane;

public sealed class TenantEntity
{
    public Guid Id { get; set; }
    public string Slug { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public TenantStatus Status { get; set; } = TenantStatus.Active;
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public List<TenantSiloEntity> Silos { get; set; } = [];
}

public sealed class TenantSiloEntity
{
    public Guid Id { get; set; }
    public Guid TenantId { get; set; }
    public PortcullisService Service { get; set; }
    public string DatabaseName { get; set; } = string.Empty;
    public TenantEntity? Tenant { get; set; }
}

public sealed class ControlPlaneDbContext(DbContextOptions<ControlPlaneDbContext> options) : DbContext(options)
{
    public DbSet<TenantEntity> Tenants => Set<TenantEntity>();
    public DbSet<TenantSiloEntity> TenantSilos => Set<TenantSiloEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<TenantEntity>(entity =>
        {
            entity.ToTable("tenants");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.Slug).IsUnique();
            entity.Property(e => e.Slug).HasMaxLength(32).IsRequired();
            entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
        });

        modelBuilder.Entity<TenantSiloEntity>(entity =>
        {
            entity.ToTable("tenant_silos");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => new { e.TenantId, e.Service }).IsUnique();
            entity.Property(e => e.DatabaseName).HasMaxLength(128).IsRequired();
            entity.HasOne(e => e.Tenant)
                .WithMany(t => t.Silos)
                .HasForeignKey(e => e.TenantId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }
}
