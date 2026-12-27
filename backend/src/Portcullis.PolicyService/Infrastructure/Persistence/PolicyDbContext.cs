using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence;

/// <summary>
/// Per-tenant silo DbContext (&lt;tenantId&gt;_portcullis_policy) with clean unprefixed RBAC/ABAC tables.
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
        modelBuilder.Entity<RoleEntity>(entity =>
        {
            entity.ToTable("roles");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.Name).IsUnique();
            entity.Property(e => e.Name).HasMaxLength(64).IsRequired();
            entity.Property(e => e.Description).HasMaxLength(256).IsRequired();
        });

        modelBuilder.Entity<RolePermissionEntity>(entity =>
        {
            entity.ToTable("role_permissions");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => new { e.RoleId, e.ResourceType, e.Action }).IsUnique();
            entity.Property(e => e.ResourceType).HasMaxLength(64).IsRequired();
            entity.Property(e => e.Action).HasMaxLength(64).IsRequired();
            entity.HasOne<RoleEntity>()
                .WithMany()
                .HasForeignKey(e => e.RoleId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<RoleAssignmentEntity>(entity =>
        {
            entity.ToTable("role_assignments");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => new { e.SubjectId, e.RoleId }).IsUnique();
            entity.HasIndex(e => e.ExpiresAtUtc);
            entity.Property(e => e.SubjectId).HasMaxLength(128).IsRequired();
            entity.HasOne<RoleEntity>()
                .WithMany()
                .HasForeignKey(e => e.RoleId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<AbacPolicyEntity>(entity =>
        {
            entity.ToTable("abac_policies");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.Name).IsUnique();
            entity.HasIndex(e => new { e.IsEnabled, e.ResourceType, e.Action });
            entity.Property(e => e.Name).HasMaxLength(128).IsRequired();
            entity.Property(e => e.ResourceType).HasMaxLength(64).IsRequired();
            entity.Property(e => e.Action).HasMaxLength(64).IsRequired();
            entity.Property(e => e.ConditionKey).HasMaxLength(64).IsRequired();
            entity.Property(e => e.ConditionValue).HasMaxLength(256).IsRequired();
        });

        modelBuilder.Entity<ScimUserEntity>(entity =>
        {
            entity.ToTable("scim_users");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.ExternalId).IsUnique();
            entity.HasIndex(e => e.UserName).IsUnique();
            entity.HasIndex(e => e.Department);
            entity.Property(e => e.ExternalId).HasMaxLength(128).IsRequired();
            entity.Property(e => e.UserName).HasMaxLength(256).IsRequired();
            entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
            entity.Property(e => e.Department).HasMaxLength(64).IsRequired();
        });

        modelBuilder.Entity<ScimGroupEntity>(entity =>
        {
            entity.ToTable("scim_groups");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.ExternalId).IsUnique();
            entity.HasIndex(e => e.DisplayName).IsUnique();
            entity.Property(e => e.ExternalId).HasMaxLength(128).IsRequired();
            entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
        });

        modelBuilder.Entity<ScimGroupMemberEntity>(entity =>
        {
            entity.ToTable("scim_group_members");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => new { e.GroupId, e.UserId }).IsUnique();
            entity.HasOne<ScimGroupEntity>()
                .WithMany()
                .HasForeignKey(e => e.GroupId)
                .OnDelete(DeleteBehavior.Cascade);
            entity.HasOne<ScimUserEntity>()
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<AccessReviewCampaignEntity>(entity =>
        {
            entity.ToTable("access_review_campaigns");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Name).HasMaxLength(128).IsRequired();
        });

        modelBuilder.Entity<AccessReviewItemEntity>(entity =>
        {
            entity.ToTable("access_review_items");
            entity.HasKey(e => e.Id);
            entity.HasIndex(e => e.SubjectId);
            entity.HasIndex(e => new { e.CampaignId, e.Decision });
            entity.Property(e => e.SubjectId).HasMaxLength(128).IsRequired();
            entity.Property(e => e.ReviewerId).HasMaxLength(128);
            entity.HasOne<AccessReviewCampaignEntity>()
                .WithMany()
                .HasForeignKey(e => e.CampaignId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }
}
