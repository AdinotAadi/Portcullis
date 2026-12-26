using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Services;
using Portcullis.AuditService.Domain.Enums;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Security;

namespace Portcullis.AuditService.Tests;

public sealed class AuditHashChainTests
{
    private static AuditDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<AuditDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new AuditDbContext(options);
    }

    [Fact]
    public async Task AppendAsync_MultipleEvents_FormsContiguousSha256HashChain()
    {
        await using var db = CreateDb();
        var service = new AuditLogService(db, new Sha256AuditHashCalculator());

        var e1 = await service.AppendAsync(
            new AuditEventRequest("user:1", null, "auth.login.succeeded", "session:a", AuditOutcome.Success),
            CancellationToken.None);

        var e2 = await service.AppendAsync(
            new AuditEventRequest("agent:helper", "user:1", "pam.jit.requested", "ssh:prod-01", AuditOutcome.Success, "{\"durationMin\":30}"),
            CancellationToken.None);

        Assert.Equal(1, e1.SequenceNumber);
        Assert.Equal(Sha256AuditHashCalculator.GenesisPrevHash, e1.PrevHash);
        Assert.Equal(64, e1.EntryHash.Length);

        Assert.Equal(2, e2.SequenceNumber);
        Assert.Equal(e1.EntryHash, e2.PrevHash);
        Assert.Equal("user:1", e2.DelegatorId);
        Assert.NotEqual(e1.EntryHash, e2.EntryHash);
    }
}
