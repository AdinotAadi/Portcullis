using Microsoft.AspNetCore.Mvc;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;

namespace Portcullis.PamProxyService.Controllers;

/// <summary>
/// Target onboarding endpoints.
/// </summary>
[ApiController]
[Route("api/pam/targets")]
public sealed class PamTargetsController(PamTargetService targets) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> List(
        [FromQuery] PamTargetType? type,
        [FromQuery] bool includeDisabled,
        CancellationToken ct) =>
        Ok(await targets.ListAsync(type, includeDisabled, ct));

    [HttpGet("{id:guid}")]
    public Task<IActionResult> Get(Guid id, CancellationToken ct) =>
        Run(async () => Ok(await targets.GetAsync(id, ct)));

    [HttpPost]
    public Task<IActionResult> Register([FromBody] TargetDefinitionRequest request, CancellationToken ct) =>
        Run(async () =>
        {
            var created = await targets.RegisterAsync(request, ct);
            return Created($"/api/pam/targets/{created.Id}", created);
        });

    [HttpPut("{id:guid}")]
    public Task<IActionResult> Update(Guid id, [FromBody] TargetDefinitionRequest request, CancellationToken ct) =>
        Run(async () => Ok(await targets.UpdateAsync(id, request, ct)));

    [HttpPost("{id:guid}/disable")]
    public Task<IActionResult> Disable(Guid id, CancellationToken ct) =>
        Run(async () => Ok(await targets.SetEnabledAsync(id, false, ct)));

    [HttpPost("{id:guid}/enable")]
    public Task<IActionResult> Enable(Guid id, CancellationToken ct) =>
        Run(async () => Ok(await targets.SetEnabledAsync(id, true, ct)));

    private async Task<IActionResult> Run(Func<Task<IActionResult>> action)
    {
        try
        {
            return await action();
        }
        catch (InvalidTargetException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (PamTargetNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (Exception ex) when (ex is DuplicatePamTargetException or PamTargetConflictException)
        {
            return Conflict(new { error = ex.Message });
        }
        catch (VaultUnavailableException ex)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = ex.Message });
        }
    }
}
