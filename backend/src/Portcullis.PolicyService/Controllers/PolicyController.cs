using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Interfaces;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Domain.Exceptions;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Controllers;

[ApiController]
public sealed class PolicyController(
    IPolicyDecisionPoint pdp,
    ScimProvisioningService scim,
    PolicyDbContext db) : ControllerBase
{
    [HttpGet("/healthz")]
    public IActionResult Health() => Ok(new { status = "ok", service = "policy" });

    [HttpPost("/access/v1/evaluation")]
    public async Task<IActionResult> Evaluate([FromBody] AuthZenEvaluationRequest request, CancellationToken ct) =>
        Ok(await pdp.EvaluateAsync(request, ct));

    [HttpGet("/api/policy/roles")]
    public async Task<IActionResult> ListRoles(CancellationToken ct)
    {
        var roles = await db.Roles
            .AsNoTracking()
            .OrderBy(r => r.Name)
            .Select(r => new { r.Id, r.Name, r.Description })
            .ToListAsync(ct);

        return Ok(roles);
    }

    [HttpPost("/scim/v2/Users")]
    public async Task<IActionResult> CreateUser([FromBody] ScimUserRequest request, CancellationToken ct)
    {
        try
        {
            var created = await scim.CreateUserAsync(request, ct);
            return Created($"/scim/v2/Users/{created.Id}", created);
        }
        catch (ScimConflictException ex)
        {
            return Conflict(new { schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:Error" }, detail = ex.Message, status = 409 });
        }
    }

    [HttpGet("/scim/v2/Users/{id:guid}")]
    public async Task<IActionResult> GetUser(Guid id, CancellationToken ct)
    {
        try
        {
            return Ok(await scim.GetUserAsync(id, ct));
        }
        catch (ScimNotFoundException ex)
        {
            return NotFound(new { schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:Error" }, detail = ex.Message, status = 404 });
        }
    }

    [HttpPost("/scim/v2/Groups")]
    public async Task<IActionResult> CreateGroup([FromBody] ScimGroupRequest request, CancellationToken ct)
    {
        try
        {
            var created = await scim.CreateGroupAsync(request, ct);
            return Created($"/scim/v2/Groups/{created.Id}", created);
        }
        catch (ScimConflictException ex)
        {
            return Conflict(new { schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:Error" }, detail = ex.Message, status = 409 });
        }
    }
}
