using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.Shared.Tenancy;

namespace Portcullis.IdentityService.Controllers;

[ApiController]
[Route("api/identity")]
public sealed class IdentityController(
    LoginService loginService,
    TotpMfaService totpService,
    ISessionStore sessionStore,
    WorkloadIdentityService workloads,
    IdentityDbContext db,
    IConfiguration configuration) : ControllerBase
{
    [HttpGet("/healthz")]
    public IActionResult Health() => Ok(new { status = "ok", service = "identity" });

    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] PasswordLoginRequest request, CancellationToken ct)
    {
        try
        {
            Guid tenantId = MySqlSiloOptionsBuilder.ResolveTenantId(configuration, request.TenantSlug) ?? Guid.Empty;
            SessionRecord session = await loginService.LoginWithPasswordAsync(tenantId, request.Email, request.Password, ct);
            return Ok(new
            {
                sessionId = session.SessionId,
                tenantId = session.TenantId,
                userId = session.UserId,
                mfaRequired = !session.MfaVerified
            });
        }
        catch (InvalidCredentialsException)
        {
            return Unauthorized();
        }
        catch (AccountLockedException)
        {
            return StatusCode(StatusCodes.Status423Locked);
        }
    }

    [HttpPost("mfa/verify")]
    public async Task<IActionResult> VerifyMfa([FromBody] MfaVerifyRequest request, CancellationToken ct)
    {
        try
        {
            await totpService.VerifyAsync(request.UserId, request.Code, ct);
            await sessionStore.MarkMfaVerifiedAsync(request.TenantId, request.SessionId, ct);
            return Ok(new { verified = true, tenantId = request.TenantId, userId = request.UserId });
        }
        catch (InvalidCredentialsException)
        {
            return Unauthorized();
        }
    }

    [HttpGet("workloads")]
    public async Task<IActionResult> ListWorkloads(CancellationToken ct)
    {
        var list = await db.NonHumanIdentities
            .AsNoTracking()
            .OrderBy(w => w.Name)
            .Select(w => new WorkloadIdentityResponse(
                w.Id,
                w.Name,
                w.Kind,
                w.SpiffeId,
                w.CredentialType,
                w.ScopeCeilingCsv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries),
                w.IsActive,
                w.CreatedAtUtc))
            .ToListAsync(ct);

        return Ok(list);
    }

    [HttpPost("workloads")]
    public async Task<IActionResult> RegisterWorkload([FromBody] RegisterWorkloadRequest request, CancellationToken ct)
    {
        try
        {
            var created = await workloads.RegisterWorkloadAsync(request, ct);
            return Created($"/api/identity/workloads/{created.Id}", created);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
    }

    [HttpPost("delegations/exchange")]
    public async Task<IActionResult> ExchangeDelegation([FromBody] ExchangeDelegationTokenRequest request, CancellationToken ct)
    {
        try
        {
            return Ok(await workloads.ExchangeDelegationTokenAsync(request, ct));
        }
        catch (WorkloadNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (Exception ex) when (ex is DelegationScopeViolationException or HitlApprovalRequiredException or InvalidSpiffeIdException)
        {
            return BadRequest(new { error = ex.Message });
        }
    }
}
