using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Services;
using Portcullis.AuditService.Domain.Entities;
using Portcullis.AuditService.Domain.Enums;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Worm;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Enums;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;

namespace Portcullis.Phase6.BreakTests;

public sealed class Phase6AdversarialTests
{
    [Fact]
    public async Task Adversarial_AiAgentPromptInjection_CannotEscalateBeyondUserOrAgentCeiling()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        var identityService = new WorkloadIdentityService(new IdentityDbContext(options));

        WorkloadIdentityResponse agent = await identityService.RegisterWorkloadAsync(new RegisterWorkloadRequest(
            "acme",
            "prompt-agent",
            WorkloadKind.AiAgent,
            WorkloadCredentialType.SpiffeSvid,
            ["vault:secret:read", "pam:break_glass"]));

        // User only has vault:secret:read; prompt injection tries pam:break_glass -> blocked
        await Assert.ThrowsAsync<DelegationScopeViolationException>(() =>
            identityService.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
                "acme",
                Guid.NewGuid(),
                ["vault:secret:read"],
                agent.Id,
                ["pam:break_glass"],
                HitlApproved: true)));
    }

    [Fact]
    public async Task Adversarial_AiAgent_CannotBypassHitlForBreakGlassOrDelete()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        var identityService = new WorkloadIdentityService(new IdentityDbContext(options));

        WorkloadIdentityResponse agent = await identityService.RegisterWorkloadAsync(new RegisterWorkloadRequest(
            "acme",
            "remediation-agent",
            WorkloadKind.AiAgent,
            WorkloadCredentialType.SpiffeSvid,
            ["pam:break_glass", "vault:secret:delete"]));

        await Assert.ThrowsAsync<HitlApprovalRequiredException>(() =>
            identityService.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
                "acme",
                Guid.NewGuid(),
                ["pam:break_glass", "vault:secret:delete"],
                agent.Id,
                ["pam:break_glass"],
                HitlApproved: false)));
    }

    [Fact]
    public async Task Adversarial_CrossTenantSpiffeSpoofing_IsRejected()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        var identityService = new WorkloadIdentityService(new IdentityDbContext(options));

        WorkloadIdentityResponse alphaAgent = await identityService.RegisterWorkloadAsync(new RegisterWorkloadRequest(
            "tenant-alpha",
            "sync-worker",
            WorkloadKind.Service,
            WorkloadCredentialType.SpiffeSvid,
            ["scim:read"]));

        await Assert.ThrowsAsync<InvalidSpiffeIdException>(() =>
            identityService.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
                "tenant-beta",
                Guid.NewGuid(),
                ["scim:read"],
                alphaAgent.Id,
                ["scim:read"])));
    }

    [Fact]
    public async Task Adversarial_AuditDbTruncationOrRewrite_IsDetectedByWormAnchor()
    {
        var options = new DbContextOptionsBuilder<AuditDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        var db = new AuditDbContext(options);
        var wormSink = new InMemoryWormAuditSink();
        var replication = new WormAuditReplicationService(db, wormSink);

        db.AuditLogs.AddRange(
            new AuditLogEntity
            {
                Id = Guid.NewGuid(),
                SequenceNumber = 1,
                OccurredAtUtc = DateTimeOffset.UtcNow.AddMinutes(-2),
                ActorId = "user-1",
                EventType = "LOGIN_SUCCESS",
                TargetResource = "identity",
                Outcome = AuditOutcome.Success,
                PrevHash = new string('0', 64),
                EntryHash = new string('a', 64)
            },
            new AuditLogEntity
            {
                Id = Guid.NewGuid(),
                SequenceNumber = 2,
                OccurredAtUtc = DateTimeOffset.UtcNow.AddMinutes(-1),
                ActorId = "user-1",
                EventType = "BREAK_GLASS_INVOKED",
                TargetResource = "prod-db",
                Outcome = AuditOutcome.Success,
                PrevHash = new string('a', 64),
                EntryHash = new string('b', 64)
            });
        await db.SaveChangesAsync();

        WormCheckpointEntity? checkpoint = await replication.ReplicatePendingAsync();
        Assert.NotNull(checkpoint);
        Assert.Equal(2, checkpoint.LastReplicatedSequence);

        WormIntegrityReport validReport = await replication.VerifyAgainstWormAsync();
        Assert.True(validReport.IsValid);

        // Attacker truncates sequence 2 from local DB to hide break-glass usage
        AuditLogEntity seq2 = await db.AuditLogs.SingleAsync(a => a.SequenceNumber == 2);
        db.AuditLogs.Remove(seq2);
        await db.SaveChangesAsync();

        WormIntegrityReport tamperedReport = await replication.VerifyAgainstWormAsync();
        Assert.False(tamperedReport.IsValid);
        Assert.Contains("missing WORM-anchored sequence 2", tamperedReport.FailureReason);
    }
}
