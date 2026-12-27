using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Domain.Enums;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Tests;

public sealed class AuthZenPolicyTests
{
    private sealed class FakeTimeProvider(DateTimeOffset initial) : TimeProvider
    {
        public DateTimeOffset Current { get; set; } = initial;
        public override DateTimeOffset GetUtcNow() => Current;
    }

    private static PolicyDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<PolicyDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new PolicyDbContext(options);
    }

    [Fact]
    public async Task EvaluateAsync_NoMatchingRoleOrPolicy_ReturnsDefaultDeny()
    {
        await using var db = CreateDb();
        var pdp = new PolicyDecisionService(db);

        var res = await pdp.EvaluateAsync(
            new AuthZenEvaluationRequest(
                new AuthZenSubject("user", "u1"),
                new AuthZenResource("vault_secret", "s1"),
                new AuthZenAction("read")),
            CancellationToken.None);

        Assert.False(res.Decision);
    }

    [Fact]
    public async Task EvaluateAsync_ActiveRbacRole_AllowsAndExpiredRoleDenies()
    {
        await using var db = CreateDb();
        var time = new FakeTimeProvider(new DateTimeOffset(2026, 12, 27, 12, 0, 0, TimeSpan.Zero));
        var roleId = Guid.NewGuid();

        db.Roles.Add(new RoleEntity { Id = roleId, Name = "VaultReader", Description = "Reads vault" });
        db.RolePermissions.Add(new RolePermissionEntity { Id = Guid.NewGuid(), RoleId = roleId, ResourceType = "vault_secret", Action = "read" });
        db.RoleAssignments.Add(new RoleAssignmentEntity
        {
            Id = Guid.NewGuid(),
            SubjectId = "u1",
            RoleId = roleId,
            ExpiresAtUtc = time.Current.AddMinutes(30)
        });
        await db.SaveChangesAsync();

        var pdp = new PolicyDecisionService(db, time);
        var req = new AuthZenEvaluationRequest(
            new AuthZenSubject("user", "u1"),
            new AuthZenResource("vault_secret", "s1"),
            new AuthZenAction("read"));

        var activeRes = await pdp.EvaluateAsync(req, CancellationToken.None);
        Assert.True(activeRes.Decision);

        time.Current = time.Current.AddMinutes(31);
        var expiredRes = await pdp.EvaluateAsync(req, CancellationToken.None);
        Assert.False(expiredRes.Decision);
    }

    [Fact]
    public async Task EvaluateAsync_AbacDenyOverridesRbacAllow()
    {
        await using var db = CreateDb();
        var roleId = Guid.NewGuid();

        db.Roles.Add(new RoleEntity { Id = roleId, Name = "Admin", Description = "Tenant admin" });
        db.RolePermissions.Add(new RolePermissionEntity { Id = Guid.NewGuid(), RoleId = roleId, ResourceType = "ssh_host", Action = "connect" });
        db.RoleAssignments.Add(new RoleAssignmentEntity { Id = Guid.NewGuid(), SubjectId = "u1", RoleId = roleId });
        db.AbacPolicies.Add(new AbacPolicyEntity
        {
            Id = Guid.NewGuid(),
            Name = "block-untrusted-country",
            Effect = PolicyEffect.Deny,
            ResourceType = "ssh_host",
            Action = "connect",
            ConditionKey = "risk_level",
            ConditionOperator = ConditionOperator.In,
            ConditionValue = "high,critical",
            IsEnabled = true
        });
        await db.SaveChangesAsync();

        var pdp = new PolicyDecisionService(db);

        var lowRisk = await pdp.EvaluateAsync(
            new AuthZenEvaluationRequest(
                new AuthZenSubject("user", "u1"),
                new AuthZenResource("ssh_host", "prod-01"),
                new AuthZenAction("connect"),
                new Dictionary<string, string> { ["risk_level"] = "low" }),
            CancellationToken.None);
        Assert.True(lowRisk.Decision);

        var highRisk = await pdp.EvaluateAsync(
            new AuthZenEvaluationRequest(
                new AuthZenSubject("user", "u1"),
                new AuthZenResource("ssh_host", "prod-01"),
                new AuthZenAction("connect"),
                new Dictionary<string, string> { ["risk_level"] = "high" }),
            CancellationToken.None);
        Assert.False(highRisk.Decision);
        Assert.Contains("block-untrusted-country", highRisk.Reason);
    }
}
