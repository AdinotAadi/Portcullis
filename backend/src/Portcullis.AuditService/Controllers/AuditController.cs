using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.Services;
using Portcullis.AuditService.Infrastructure.Persistence;

namespace Portcullis.AuditService.Controllers;

[ApiController]
[Route("api/audit")]
public sealed class AuditController(AuditDbContext db, WormAuditReplicationService worm) : ControllerBase
{
    [HttpGet("/healthz")]
    public IActionResult Health() => Ok(new { status = "ok", service = "audit" });

    [HttpGet("logs")]
    public async Task<IActionResult> ListLogs(CancellationToken ct)
    {
        var logs = await db.AuditLogs
            .AsNoTracking()
            .OrderByDescending(a => a.SequenceNumber)
            .Take(100)
            .ToListAsync(ct);

        return Ok(logs);
    }

    [HttpGet("verify")]
    public async Task<IActionResult> Verify(CancellationToken ct) =>
        Ok(await worm.VerifyAgainstWormAsync(ct));
}
