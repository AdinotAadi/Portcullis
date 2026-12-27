using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Domain.Enums;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Tests;

public sealed class JmlAndAccessReviewTests
{
    private static PolicyDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<PolicyDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new PolicyDbContext(options);
    }

    [Fact]
    public async Task JoinerMoverLeaver_UpdatesAndRevokesEntitlementsInRealTime()
    {
        await using var db = CreateDb();
        var engRole = Guid.NewGuid();
        var finRole = Guid.NewGuid();
        db.Roles.AddRange(
            new RoleEntity { Id = engRole, Name = "EngSSH", Description = "Engineering SSH" },
            new RoleEntity { Id = finRole, Name = "FinLedger", Description = "Finance Ledger" });
        db.RolePermissions.AddRange(
            new RolePermissionEntity { Id = Guid.NewGuid(), RoleId = engRole, ResourceType = "ssh_host", Action = "connect" },
            new RolePermissionEntity { Id = Guid.NewGuid(), RoleId = finRole, ResourceType = "ledger", Action = "read" });
        await db.SaveChangesAsync();

        var scim = new ScimProvisioningService(db);
        var user = await scim.CreateUserAsync(new ScimUserRequest("e-1", "bob@acme.io", "Bob", "Eng"), CancellationToken.None);
        var jml = new JmlLifecycleService(db);
        var pdp = new PolicyDecisionService(db);

        // Joiner: gets EngSSH
        await jml.OnJoinerAsync("bob", [engRole], CancellationToken.None);
        Assert.True((await pdp.EvaluateAsync(new AuthZenEvaluationRequest(new AuthZenSubject("user", "bob"), new AuthZenResource("ssh_host", "h1"), new AuthZenAction("connect")), CancellationToken.None)).Decision);

        // Mover: EngSSH revoked, FinLedger granted
        await jml.OnMoverAsync("bob", [engRole], [finRole], CancellationToken.None);
        Assert.False((await pdp.EvaluateAsync(new AuthZenEvaluationRequest(new AuthZenSubject("user", "bob"), new AuthZenResource("ssh_host", "h1"), new AuthZenAction("connect")), CancellationToken.None)).Decision);
        Assert.True((await pdp.EvaluateAsync(new AuthZenEvaluationRequest(new AuthZenSubject("user", "bob"), new AuthZenResource("ledger", "l1"), new AuthZenAction("read")), CancellationToken.None)).Decision);

        // Leaver: SCIM user deactivated and all roles revoked
        await jml.OnLeaverAsync(user.Id, "bob", CancellationToken.None);
        Assert.False((await scim.GetUserAsync(user.Id, CancellationToken.None)).Active);
        Assert.False((await pdp.EvaluateAsync(new AuthZenEvaluationRequest(new AuthZenSubject("user", "bob"), new AuthZenResource("ledger", "l1"), new AuthZenAction("read")), CancellationToken.None)).Decision);
    }

    [Fact]
    public async Task AccessReview_RevokeDecision_RemovesRoleAssignmentImmediately()
    {
        await using var db = CreateDb();
        var roleId = Guid.NewGuid();
        db.Roles.Add(new RoleEntity { Id = roleId, Name = "VaultAdmin", Description = "Vault admin" });
        db.RolePermissions.Add(new RolePermissionEntity { Id = Guid.NewGuid(), RoleId = roleId, ResourceType = "vault_secret", Action = "write" });
        await db.SaveChangesAsync();

        var jml = new JmlLifecycleService(db);
        await jml.OnJoinerAsync("alice", [roleId], CancellationToken.None);

        var reviews = new AccessReviewService(db);
        var campaign = await reviews.CreateCampaignAsync("Q4 Entitlement Review", DateTimeOffset.UtcNow.AddDays(7), CancellationToken.None);
        var item = await db.AccessReviewItems.FirstAsync(i => i.CampaignId == campaign.Id);

        await reviews.DecideItemAsync(item.Id, "manager:1", ReviewDecision.Revoked, CancellationToken.None);

        var pdp = new PolicyDecisionService(db);
        var eval = await pdp.EvaluateAsync(
            new AuthZenEvaluationRequest(new AuthZenSubject("user", "alice"), new AuthZenResource("vault_secret", "s1"), new AuthZenAction("write")),
            CancellationToken.None);
        Assert.False(eval.Decision);
    }
}
