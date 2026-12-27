using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Audit;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Tests;

public sealed class JitAccessWorkflowTests
{
    private static (PamDbContext Db, JitAccessService Service, InMemoryJitAuditEmitter Audit) CreateSut()
    {
        var options = new DbContextOptionsBuilder<PamDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;

        var db = new PamDbContext(options);
        var audit = new InMemoryJitAuditEmitter();
        var service = new JitAccessService(db, audit);
        return (db, service, audit);
    }

    [Fact]
    public async Task SubmitAndApproveJitRequest_EnforcesFourEyes_AndActivatesGrant()
    {
        var (_, service, audit) = CreateSut();
        Guid requesterId = Guid.NewGuid();
        Guid approverId = Guid.NewGuid();
        Guid secretId = Guid.NewGuid();

        JitRequestResponse submitted = await service.SubmitRequestAsync(new SubmitJitRequest(
            requesterId,
            PamTargetType.Database,
            "prod-mysql-primary",
            secretId,
            "INC-1042: Investigate slow query",
            60));

        Assert.Equal(JitRequestStatus.Pending, submitted.Status);
        Assert.False(submitted.IsBreakGlass);

        // Self-approval must fail four-eyes check
        await Assert.ThrowsAsync<SelfApprovalNotAllowedException>(() =>
            service.ApproveRequestAsync(submitted.Id, requesterId));

        JitRequestResponse approved = await service.ApproveRequestAsync(submitted.Id, approverId);
        Assert.Equal(JitRequestStatus.Approved, approved.Status);
        Assert.Equal(approverId, approved.ApproverId);
        Assert.NotNull(approved.ExpiresAtUtc);

        bool active = await service.IsGrantActiveAsync(approved.Id, requesterId, DateTimeOffset.UtcNow);
        Assert.True(active);
        Assert.Contains(audit.Events, e => e.Action == "JIT_APPROVED" && e.RequestId == approved.Id);
    }

    [Fact]
    public async Task BreakGlass_GrantsImmediateShortTtl_AndEmitsCriticalAuditEvent()
    {
        var (_, service, audit) = CreateSut();
        Guid responderId = Guid.NewGuid();

        await Assert.ThrowsAsync<InvalidJitStateException>(() =>
            service.InvokeBreakGlassAsync(new BreakGlassRequest(
                responderId,
                PamTargetType.Cloud,
                "arn:aws:iam::123456789012:role/EmergencyAdmin",
                Guid.NewGuid(),
                "SEV-1 outage",
                60))); // Exceeds 30-min cap

        JitRequestResponse grant = await service.InvokeBreakGlassAsync(new BreakGlassRequest(
            responderId,
            PamTargetType.Cloud,
            "arn:aws:iam::123456789012:role/EmergencyAdmin",
            Guid.NewGuid(),
            "SEV-1 outage mitigation",
            15));

        Assert.True(grant.IsBreakGlass);
        Assert.Equal(JitRequestStatus.Approved, grant.Status);
        Assert.Contains(audit.Events, e => e.Action == "BREAK_GLASS_INVOKED" && e.Severity == "CRITICAL");
    }

    [Fact]
    public async Task RevokeAndExpire_DeactivateGrantImmediately()
    {
        var (_, service, _) = CreateSut();
        Guid requesterId = Guid.NewGuid();
        Guid approverId = Guid.NewGuid();

        JitRequestResponse r1 = await service.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, PamTargetType.Ssh, "bastion-eu-1", Guid.NewGuid(), "Patch kernel", 30));
        await service.ApproveRequestAsync(r1.Id, approverId);

        JitRequestResponse revoked = await service.RevokeRequestAsync(r1.Id, approverId);
        Assert.Equal(JitRequestStatus.Revoked, revoked.Status);
        Assert.False(await service.IsGrantActiveAsync(r1.Id, requesterId, DateTimeOffset.UtcNow));

        JitRequestResponse r2 = await service.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, PamTargetType.WebApp, "https://admin.internal", Guid.NewGuid(), "Check billing", 10));
        JitRequestResponse approved2 = await service.ApproveRequestAsync(r2.Id, approverId);

        int expiredCount = await service.ExpireDueGrantsAsync(approved2.ExpiresAtUtc!.Value.AddSeconds(1));
        Assert.Equal(1, expiredCount);
        Assert.False(await service.IsGrantActiveAsync(r2.Id, requesterId, approved2.ExpiresAtUtc.Value.AddSeconds(1)));
    }
}
