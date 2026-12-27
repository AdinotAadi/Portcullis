using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Enums;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;

namespace Portcullis.IdentityService.Tests;

public sealed class WorkloadDelegationTests
{
    private static WorkloadIdentityService CreateSut()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;

        return new WorkloadIdentityService(new IdentityDbContext(options));
    }

    [Fact]
    public async Task RegisterAndExchangeDelegation_EnforcesScopeIntersection_AndBindsSubAndAct()
    {
        WorkloadIdentityService sut = CreateSut();
        Guid userId = Guid.NewGuid();

        WorkloadIdentityResponse agent = await sut.RegisterWorkloadAsync(new RegisterWorkloadRequest(
            "acme-corp",
            "triage-agent",
            WorkloadKind.AiAgent,
            WorkloadCredentialType.SpiffeSvid,
            ["vault:secret:read", "pam:session:open"]));

        Assert.Equal("spiffe://acme-corp.portcullis.local/workload/triage-agent", agent.SpiffeId);

        DelegatedTokenResponse token = await sut.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
            "acme-corp",
            userId,
            ["vault:secret:read", "vault:secret:delete"],
            agent.Id,
            ["vault:secret:read"]));

        Assert.Equal(userId, token.SubjectUserId);
        Assert.Equal(agent.Id, token.ActorWorkloadId);
        Assert.Equal(["vault:secret:read"], token.EffectiveScopes);
    }

    [Fact]
    public async Task ExchangeDelegation_RejectsScopeEscalationAndMissingHitl()
    {
        WorkloadIdentityService sut = CreateSut();
        Guid userId = Guid.NewGuid();

        WorkloadIdentityResponse agent = await sut.RegisterWorkloadAsync(new RegisterWorkloadRequest(
            "acme-corp",
            "ops-agent",
            WorkloadKind.AiAgent,
            WorkloadCredentialType.SpiffeSvid,
            ["vault:secret:read", "vault:secret:delete"]));

        // User lacks vault:secret:delete, so agent cannot escalate to it
        await Assert.ThrowsAsync<DelegationScopeViolationException>(() =>
            sut.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
                "acme-corp",
                userId,
                ["vault:secret:read"],
                agent.Id,
                ["vault:secret:delete"],
                HitlApproved: true)));

        // Both user and agent have vault:secret:delete, but HITL is false -> blocked
        await Assert.ThrowsAsync<HitlApprovalRequiredException>(() =>
            sut.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
                "acme-corp",
                userId,
                ["vault:secret:read", "vault:secret:delete"],
                agent.Id,
                ["vault:secret:delete"],
                HitlApproved: false)));

        // With HITL approved -> succeeds
        DelegatedTokenResponse approved = await sut.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
            "acme-corp",
            userId,
            ["vault:secret:read", "vault:secret:delete"],
            agent.Id,
            ["vault:secret:delete"],
            HitlApproved: true));

        Assert.True(approved.HitlApproved);
        Assert.Equal(["vault:secret:delete"], approved.EffectiveScopes);
    }

    [Fact]
    public async Task ExchangeDelegation_RejectsCrossTenantSpiffeDomain()
    {
        WorkloadIdentityService sut = CreateSut();

        WorkloadIdentityResponse agent = await sut.RegisterWorkloadAsync(new RegisterWorkloadRequest(
            "tenant-alpha",
            "ci-runner",
            WorkloadKind.CiRunner,
            WorkloadCredentialType.SpiffeSvid,
            ["vault:secret:read"]));

        await Assert.ThrowsAsync<InvalidSpiffeIdException>(() =>
            sut.ExchangeDelegationTokenAsync(new ExchangeDelegationTokenRequest(
                "tenant-beta",
                Guid.NewGuid(),
                ["vault:secret:read"],
                agent.Id,
                ["vault:secret:read"])));
    }
}
