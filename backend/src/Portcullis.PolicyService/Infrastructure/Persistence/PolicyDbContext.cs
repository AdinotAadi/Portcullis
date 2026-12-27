using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence;

/// <summary>
/// Per-tenant silo DbContext (&lt;tenantId&gt;_portcullis_policy) with clean unprefixed RBAC/ABAC/SCIM tables.
/// </summary>
public sealed class PolicyDbContext(DbContextOptions<PolicyDbContext> options) : DbContext(options)
{
    public DbSet<RoleEntity> Roles => Set<RoleEntity>();
    public DbSet<RolePermissionEntity> RolePermissions => Set<RolePermissionEntity>();
    public DbSet<RoleAssignmentEntity> RoleAssignments => Set<RoleAssignmentEntity>();
    public DbSet<AbacPolicyEntity> AbacPolicies => Set<AbacPolicyEntity>();
    public DbSet<ScimUserEntity> ScimUsers => Set<ScimUserEntity>();
    public DbSet<ScimGroupEntity> ScimGroups => Set<ScimGroupEntity>();
    public DbSet<ScimGroupMemberEntity> ScimGroupMembers => Set<ScimGroupMemberEntity>();
    public DbSet<AccessReviewCampaignEntity> AccessReviewCampaigns => Set<AccessReviewCampaignEntity>();
    public DbSet<AccessReviewItemEntity> AccessReviewItems => Set<AccessReviewItemEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(PolicyDbContext).Assembly);
    }
}
