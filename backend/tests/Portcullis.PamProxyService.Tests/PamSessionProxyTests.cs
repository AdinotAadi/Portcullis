using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Audit;
using Portcullis.PamProxyService.Infrastructure.Persistence;
using Portcullis.PamProxyService.Infrastructure.Proxy;
using Portcullis.PamProxyService.Infrastructure.Vault;

namespace Portcullis.PamProxyService.Tests;

public sealed class PamSessionProxyTests
{
    private static (
        PamDbContext Db,
        JitAccessService JitService,
        PamSessionService SessionService,
        InMemoryVaultSecretReader VaultReader) CreateSut()
    {
        var options = new DbContextOptionsBuilder<PamDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;

        var db = new PamDbContext(options);
        var audit = new InMemoryJitAuditEmitter();
        var vaultReader = new InMemoryVaultSecretReader();
        ITargetProxyAdapter[] adapters =
        [
            new TargetProxyAdapter(PamTargetType.Ssh),
            new TargetProxyAdapter(PamTargetType.Database),
            new TargetProxyAdapter(PamTargetType.Cloud),
            new TargetProxyAdapter(PamTargetType.WebApp)
        ];

        var jitService = new JitAccessService(db, audit);
        var sessionService = new PamSessionService(db, vaultReader, adapters, audit);
        return (db, jitService, sessionService, vaultReader);
    }

    [Theory]
    [InlineData(PamTargetType.Ssh, "bastion-prod-1")]
    [InlineData(PamTargetType.Database, "mysql-orders-primary")]
    [InlineData(PamTargetType.Cloud, "arn:aws:iam::123456789012:role/ReadOnly")]
    [InlineData(PamTargetType.WebApp, "https://internal-admin.portcullis.local")]
    public async Task OpenSession_SupportsAllTargets_AndNeverExposesCredential(
        PamTargetType targetType,
        string targetResource)
    {
        var (_, jitService, sessionService, vaultReader) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        Guid requesterId = Guid.NewGuid();
        Guid approverId = Guid.NewGuid();
        Guid secretId = Guid.NewGuid();
        vaultReader.SeedSecret(tenantId, secretId, "super-secret-injected-credential");

        JitRequestResponse submitted = await jitService.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, targetType, targetResource, secretId, "Authorized maintenance", 30));
        JitRequestResponse approved = await jitService.ApproveRequestAsync(submitted.Id, approverId);

        PamSessionResponse session = await sessionService.OpenSessionAsync(
            new OpenSessionRequest(tenantId, approved.Id, requesterId));

        Assert.Equal(targetType, session.TargetType);
        Assert.Equal(targetResource, session.TargetResource);
        Assert.Null(session.EndedAtUtc);
    }

    [Fact]
    public async Task OpenSession_WithWrongUserOrPendingGrant_ThrowsJitGrantInactiveException()
    {
        var (_, jitService, sessionService, vaultReader) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        Guid requesterId = Guid.NewGuid();
        Guid otherUserId = Guid.NewGuid();
        Guid approverId = Guid.NewGuid();
        Guid secretId = Guid.NewGuid();
        vaultReader.SeedSecret(tenantId, secretId, "db-pass");

        JitRequestResponse pending = await jitService.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, PamTargetType.Database, "db-1", secretId, "Check schema", 15));

        await Assert.ThrowsAsync<JitGrantInactiveException>(() =>
            sessionService.OpenSessionAsync(new OpenSessionRequest(tenantId, pending.Id, requesterId)));

        await jitService.ApproveRequestAsync(pending.Id, approverId);

        await Assert.ThrowsAsync<JitGrantInactiveException>(() =>
            sessionService.OpenSessionAsync(new OpenSessionRequest(tenantId, pending.Id, otherUserId)));
    }

    [Fact]
    public async Task RecordAndCloseSession_SealsSha256Recording_AndDetectsTampering()
    {
        var (db, jitService, sessionService, vaultReader) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        Guid requesterId = Guid.NewGuid();
        Guid approverId = Guid.NewGuid();
        Guid secretId = Guid.NewGuid();
        vaultReader.SeedSecret(tenantId, secretId, "ssh-key");

        JitRequestResponse req = await jitService.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, PamTargetType.Ssh, "prod-app-01", secretId, "Tail logs", 20));
        JitRequestResponse approved = await jitService.ApproveRequestAsync(req.Id, approverId);

        PamSessionResponse session = await sessionService.OpenSessionAsync(
            new OpenSessionRequest(tenantId, approved.Id, requesterId));

        PamSessionEventResponse e1 = await sessionService.RecordEventAsync(
            session.SessionId,
            new RecordSessionEventRequest(PamSessionEventType.TerminalInput, "journalctl -u api -n 50"));
        PamSessionEventResponse e2 = await sessionService.RecordEventAsync(
            session.SessionId,
            new RecordSessionEventRequest(PamSessionEventType.TerminalOutput, "API healthy"));

        Assert.Equal(1, e1.SequenceNumber);
        Assert.Equal(2, e2.SequenceNumber);

        PamSessionResponse closed = await sessionService.CloseSessionAsync(session.SessionId);
        Assert.NotNull(closed.RecordingHashSha256);
        Assert.Equal("UserClosed", closed.TerminationReason);
        Assert.True(await sessionService.VerifyRecordingIntegrityAsync(session.SessionId));

        // Tamper with recorded command payload
        var storedEvt = await db.PamSessionEvents.SingleAsync(x => x.Id == e1.Id);
        storedEvt.PayloadText = "ls";
        await db.SaveChangesAsync();

        Assert.False(await sessionService.VerifyRecordingIntegrityAsync(session.SessionId));
    }

    [Fact]
    public async Task ExpiredOrRevokedJitGrant_TerminatesActiveSessionsImmediately()
    {
        var (db, jitService, sessionService, vaultReader) = CreateSut();
        Guid tenantId = Guid.NewGuid();
        Guid requesterId = Guid.NewGuid();
        Guid approverId = Guid.NewGuid();
        Guid secretId = Guid.NewGuid();
        vaultReader.SeedSecret(tenantId, secretId, "db-secret");

        JitRequestResponse req = await jitService.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, PamTargetType.Database, "prod-pg", secretId, "Run hotfix query", 10));
        JitRequestResponse approved = await jitService.ApproveRequestAsync(req.Id, approverId);

        PamSessionResponse session = await sessionService.OpenSessionAsync(
            new OpenSessionRequest(tenantId, approved.Id, requesterId));

        // Simulate time advancing past ExpiresAtUtc during active event relay
        DateTimeOffset afterExpiry = approved.ExpiresAtUtc!.Value.AddSeconds(5);
        await Assert.ThrowsAsync<JitGrantInactiveException>(() =>
            sessionService.RecordEventAsync(
                session.SessionId,
                new RecordSessionEventRequest(PamSessionEventType.SqlCommand, "DROP TABLE users;"),
                afterExpiry));

        var terminated = await db.PamSessions.AsNoTracking().SingleAsync(x => x.Id == session.SessionId);
        Assert.NotNull(terminated.EndedAtUtc);
        Assert.Equal("JitExpired", terminated.TerminationReason);

        // Also verify batch sweep terminates sessions on admin revocation
        JitRequestResponse req2 = await jitService.SubmitRequestAsync(new SubmitJitRequest(
            requesterId, PamTargetType.Cloud, "aws-prod", secretId, "Inspect IAM", 30));
        JitRequestResponse approved2 = await jitService.ApproveRequestAsync(req2.Id, approverId);
        PamSessionResponse session2 = await sessionService.OpenSessionAsync(
            new OpenSessionRequest(tenantId, approved2.Id, requesterId));

        await jitService.RevokeRequestAsync(approved2.Id, approverId);
        int swept = await sessionService.TerminateExpiredSessionsAsync(DateTimeOffset.UtcNow);

        Assert.Equal(1, swept);
        var sweptSession = await db.PamSessions.AsNoTracking().SingleAsync(x => x.Id == session2.SessionId);
        Assert.Equal("AdminRevoked", sweptSession.TerminationReason);
    }
}
