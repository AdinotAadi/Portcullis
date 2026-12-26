using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Services;
using Portcullis.AuditService.Domain.Enums;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Security;

namespace Portcullis.AuditService.Tests;

public sealed class AuditChainVerifierTests
{
    private static AuditDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<AuditDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new AuditDbContext(options);
    }

    [Fact]
    public async Task VerifyAsync_IntactChain_ReturnsTrueWithVerifiedCount()
    {
        await using var db = CreateDb();
        var hashCalc = new Sha256AuditHashCalculator();
        var logger = new AuditLogService(db, hashCalc);
        var verifier = new AuditChainVerifierService(db, hashCalc);

        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.login", "sess:1", AuditOutcome.Success), CancellationToken.None);
        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.mfa", "totp:1", AuditOutcome.Success), CancellationToken.None);
        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.logout", "sess:1", AuditOutcome.Success), CancellationToken.None);

        var result = await verifier.VerifyAsync(CancellationToken.None);

        Assert.True(result.IsIntact);
        Assert.Equal(3, result.VerifiedCount);
        Assert.Null(result.BrokenAtSequenceNumber);
    }

    [Fact]
    public async Task VerifyAsync_TamperedRowPayload_DetectsExactSequenceNumber()
    {
        await using var db = CreateDb();
        var hashCalc = new Sha256AuditHashCalculator();
        var logger = new AuditLogService(db, hashCalc);
        var verifier = new AuditChainVerifierService(db, hashCalc);

        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.login", "sess:1", AuditOutcome.Success), CancellationToken.None);
        var row2 = await logger.AppendAsync(new AuditEventRequest("user:1", null, "pam.jit.denied", "ssh:prod", AuditOutcome.Denied), CancellationToken.None);
        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.logout", "sess:1", AuditOutcome.Success), CancellationToken.None);

        // Simulate ABU-3: attacker alters row 2 outcome in DB
        row2.Outcome = AuditOutcome.Success;
        await db.SaveChangesAsync();

        var result = await verifier.VerifyAsync(CancellationToken.None);

        Assert.False(result.IsIntact);
        Assert.Equal(2, result.BrokenAtSequenceNumber);
        Assert.Contains("EntryHash mismatch", result.FailureReason);
    }

    [Fact]
    public async Task VerifyAsync_DeletedMiddleRow_DetectsSequenceGap()
    {
        await using var db = CreateDb();
        var hashCalc = new Sha256AuditHashCalculator();
        var logger = new AuditLogService(db, hashCalc);
        var verifier = new AuditChainVerifierService(db, hashCalc);

        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.login", "sess:1", AuditOutcome.Success), CancellationToken.None);
        var row2 = await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.mfa", "totp:1", AuditOutcome.Success), CancellationToken.None);
        await logger.AppendAsync(new AuditEventRequest("user:1", null, "auth.logout", "sess:1", AuditOutcome.Success), CancellationToken.None);

        db.AuditLogs.Remove(row2);
        await db.SaveChangesAsync();

        var result = await verifier.VerifyAsync(CancellationToken.None);

        Assert.False(result.IsIntact);
        Assert.Equal(2, result.BrokenAtSequenceNumber);
    }
}
