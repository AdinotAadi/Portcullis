using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Domain.Entities;

namespace Portcullis.PamProxyService.Infrastructure.Persistence;

/// <summary>
/// Per-tenant silo DbContext (&lt;tenantId&gt;_portcullis_pam) with clean unprefixed PAM tables.
/// </summary>
public sealed class PamDbContext(DbContextOptions<PamDbContext> options) : DbContext(options)
{
    public DbSet<JitAccessRequestEntity> JitAccessRequests => Set<JitAccessRequestEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(PamDbContext).Assembly);
    }
}
