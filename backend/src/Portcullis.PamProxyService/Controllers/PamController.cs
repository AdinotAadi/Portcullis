using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Controllers;

[ApiController]
[Route("api/pam")]
public sealed class PamController(
    PamDbContext db,
    JitAccessService jit,
    PamSessionService sessions) : ControllerBase
{
    [HttpGet("/healthz")]
    public IActionResult Health() => Ok(new { status = "ok", service = "pam-proxy" });

    [HttpGet("jit/requests")]
    public async Task<IActionResult> ListJitRequests(CancellationToken ct)
    {
        var requests = await db.JitAccessRequests
            .AsNoTracking()
            .OrderByDescending(r => r.CreatedAtUtc)
            .Select(r => new JitRequestResponse(
                r.Id,
                r.RequesterId,
                r.TargetType,
                r.TargetResource,
                r.VaultSecretId,
                r.Justification,
                r.Status,
                r.RequestedDurationMinutes,
                r.IsBreakGlass,
                r.ApproverId,
                r.ApprovedAtUtc,
                r.ExpiresAtUtc,
                r.RevokedAtUtc,
                r.CreatedAtUtc))
            .ToListAsync(ct);

        return Ok(requests);
    }

    [HttpPost("jit/requests")]
    public async Task<IActionResult> SubmitJitRequest([FromBody] SubmitJitRequest request, CancellationToken ct)
    {
        try
        {
            var created = await jit.SubmitRequestAsync(request, ct);
            return Created($"/api/pam/jit/requests/{created.Id}", created);
        }
        catch (InvalidJitStateException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPost("jit/requests/{requestId:guid}/approve")]
    public async Task<IActionResult> ApproveJitRequest(Guid requestId, [FromQuery] Guid approverId, CancellationToken ct)
    {
        try
        {
            return Ok(await jit.ApproveRequestAsync(requestId, approverId, ct));
        }
        catch (JitRequestNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (SelfApprovalNotAllowedException)
        {
            return Forbid();
        }
        catch (InvalidJitStateException ex)
        {
            return Conflict(new { error = ex.Message });
        }
    }

    [HttpPost("jit/requests/{requestId:guid}/deny")]
    public async Task<IActionResult> DenyJitRequest(Guid requestId, [FromQuery] Guid approverId, CancellationToken ct)
    {
        try
        {
            return Ok(await jit.DenyRequestAsync(requestId, approverId, ct));
        }
        catch (JitRequestNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (InvalidJitStateException ex)
        {
            return Conflict(new { error = ex.Message });
        }
    }

    [HttpPost("jit/break-glass")]
    public async Task<IActionResult> InvokeBreakGlass([FromBody] BreakGlassRequest request, CancellationToken ct)
    {
        try
        {
            return Ok(await jit.InvokeBreakGlassAsync(request, ct));
        }
        catch (InvalidJitStateException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPost("jit/requests/{requestId:guid}/revoke")]
    public async Task<IActionResult> RevokeJitRequest(Guid requestId, [FromQuery] Guid actorId, CancellationToken ct)
    {
        try
        {
            return Ok(await jit.RevokeRequestAsync(requestId, actorId, ct));
        }
        catch (JitRequestNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (InvalidJitStateException ex)
        {
            return Conflict(new { error = ex.Message });
        }
    }

    [HttpGet("sessions")]
    public async Task<IActionResult> ListSessions(CancellationToken ct)
    {
        var list = await db.PamSessions
            .AsNoTracking()
            .OrderByDescending(s => s.StartedAtUtc)
            .Select(s => new PamSessionResponse(
                s.Id,
                s.JitRequestId,
                s.UserId,
                s.TargetType,
                s.TargetResource,
                s.StartedAtUtc,
                s.EndedAtUtc,
                s.TerminationReason,
                s.RecordingHashSha256))
            .ToListAsync(ct);

        return Ok(list);
    }

    [HttpPost("sessions")]
    public async Task<IActionResult> OpenSession([FromBody] OpenSessionRequest request, CancellationToken ct)
    {
        try
        {
            var opened = await sessions.OpenSessionAsync(request, null, ct);
            return Created($"/api/pam/sessions/{opened.SessionId}", opened);
        }
        catch (JitGrantInactiveException)
        {
            return Forbid();
        }
    }

    [HttpPost("sessions/{sessionId:guid}/events")]
    public async Task<IActionResult> RecordEvent(
        Guid sessionId,
        [FromBody] RecordSessionEventRequest request,
        CancellationToken ct)
    {
        try
        {
            return Ok(await sessions.RecordEventAsync(sessionId, request, null, ct));
        }
        catch (PamSessionNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (PamSessionClosedException ex)
        {
            return Conflict(new { error = ex.Message });
        }
        catch (JitGrantInactiveException)
        {
            return Forbid();
        }
    }

    [HttpPost("sessions/{sessionId:guid}/close")]
    public async Task<IActionResult> CloseSession(Guid sessionId, CancellationToken ct)
    {
        try
        {
            return Ok(await sessions.CloseSessionAsync(sessionId, "UserClosed", null, ct));
        }
        catch (PamSessionNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
    }

    [HttpGet("sessions/{sessionId:guid}/verify")]
    public async Task<IActionResult> VerifySession(Guid sessionId, CancellationToken ct)
    {
        try
        {
            bool valid = await sessions.VerifyRecordingIntegrityAsync(sessionId, ct);
            return Ok(new { sessionId, integrityValid = valid });
        }
        catch (PamSessionNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
    }
}
