using Microsoft.EntityFrameworkCore;
using Portcullis.Shared.Tenancy;

namespace Portcullis.ControlPlane;

public sealed class TenantRegistryService(ControlPlaneDbContext db)
{
    /// <summary>
    /// Creates a tenant and registers isolated per-service MySQL silo metadata.
    /// </summary>
    public async Task<TenantEntity> CreateTenantAsync(string slug, string displayName, CancellationToken ct)
    {
        var normalizedSlug = slug.Trim().ToLowerInvariant();
        if (!SubdomainTenantParser.IsValidSlug(normalizedSlug))
        {
            throw new InvalidTenantHostException($"Tenant slug '{slug}' is invalid.");
        }

        if (await db.Tenants.AnyAsync(t => t.Slug == normalizedSlug, ct))
        {
            throw new DuplicateTenantException($"Tenant slug '{normalizedSlug}' already exists.");
        }

        var tenantId = Guid.NewGuid();
        var tenant = new TenantEntity
        {
            Id = tenantId,
            Slug = normalizedSlug,
            DisplayName = displayName.Trim(),
            Status = TenantStatus.Active,
            CreatedAt = DateTimeOffset.UtcNow,
            Silos = Enum.GetValues<PortcullisService>()
                .Select(service => new TenantSiloEntity
                {
                    Id = Guid.NewGuid(),
                    TenantId = tenantId,
                    Service = service,
                    DatabaseName = TenantSiloNaming.BuildDatabaseName(service, tenantId)
                })
                .ToList()
        };

        db.Tenants.Add(tenant);
        await db.SaveChangesAsync(ct);
        return tenant;
    }

    public async Task SuspendTenantAsync(Guid tenantId, CancellationToken ct)
    {
        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId, ct)
            ?? throw new TenantNotFoundException($"Tenant '{tenantId}' was not found.");

        tenant.Status = TenantStatus.Suspended;
        await db.SaveChangesAsync(ct);
    }

    /// <summary>
    /// Resolves a tenant silo from Host subdomain and enforces active status and session-bound tenant match.
    /// </summary>
    public async Task<TenantSiloContext> ResolveByHostAsync(
        string? hostHeader,
        PortcullisService service,
        Guid? expectedSessionTenantId,
        CancellationToken ct)
    {
        var slug = SubdomainTenantParser.ExtractSlug(hostHeader);

        var tenant = await db.Tenants
            .AsNoTracking()
            .Include(t => t.Silos)
            .FirstOrDefaultAsync(t => t.Slug == slug, ct)
            ?? throw new TenantNotFoundException($"Tenant '{slug}' was not found.");

        if (tenant.Status == TenantStatus.Suspended)
        {
            throw new TenantSuspendedException($"Tenant '{slug}' is suspended.");
        }

        if (expectedSessionTenantId.HasValue && expectedSessionTenantId.Value != tenant.Id)
        {
            throw new TenantMismatchException($"Session tenant '{expectedSessionTenantId}' does not match host tenant '{tenant.Id}'.");
        }

        var silo = tenant.Silos.FirstOrDefault(s => s.Service == service)
            ?? throw new TenantNotFoundException($"Silo for service '{service}' and tenant '{slug}' was not found.");

        return new TenantSiloContext(tenant.Id, tenant.Slug, service, silo.DatabaseName);
    }

    public async Task<IReadOnlyList<TenantSiloContext>> ListActiveSilosAsync(PortcullisService service, CancellationToken ct)
    {
        return await db.TenantSilos
            .Include(s => s.Tenant)
            .Where(s => s.Service == service && s.Tenant != null && s.Tenant.Status == TenantStatus.Active)
            .Select(s => new TenantSiloContext(s.TenantId, s.Tenant!.Slug, s.Service, s.DatabaseName))
            .ToListAsync(ct);
    }
}
