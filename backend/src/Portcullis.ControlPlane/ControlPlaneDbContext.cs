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
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(ControlPlaneDbContext).Assembly);
    }
}
