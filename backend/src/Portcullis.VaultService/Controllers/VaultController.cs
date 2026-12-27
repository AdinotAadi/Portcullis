using System.Security.Cryptography;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Application.DTOs;
using Portcullis.VaultService.Application.Services;
using Portcullis.VaultService.Domain.Exceptions;
using Portcullis.VaultService.Infrastructure.Persistence;

namespace Portcullis.VaultService.Controllers;

[ApiController]
[Route("api/vault/{tenantId:guid}")]
public sealed class VaultController(
    VaultDbContext db,
    VaultSecretService vault,
    VaultRotationService rotation) : ControllerBase
{
    [HttpGet("/healthz")]
    public IActionResult Health() => Ok(new { status = "ok", service = "vault" });

    [HttpGet("secrets")]
    public async Task<IActionResult> ListSecrets(Guid tenantId, CancellationToken ct)
    {
        _ = tenantId;
        var secrets = await db.VaultSecrets
            .AsNoTracking()
            .OrderBy(s => s.Name)
            .Select(s => new VaultSecretMetadataResponse(
                s.Id,
                s.Name,
                s.TargetType,
                s.KeyVersion,
                s.SecretVersion,
                s.NextRotationAtUtc,
                s.UpdatedAtUtc))
            .ToListAsync(ct);

        return Ok(secrets);
    }

    [HttpPost("secrets")]
    public async Task<IActionResult> StoreSecret(
        Guid tenantId,
        [FromBody] StoreSecretRequest request,
        CancellationToken ct)
    {
        try
        {
            var metadata = await vault.StoreSecretAsync(tenantId, request, ct);
            return Created($"/api/vault/{tenantId}/secrets/{metadata.SecretId}", metadata);
        }
        catch (DuplicateVaultSecretException ex)
        {
            return Conflict(new { error = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (CryptographicException)
        {
            return Forbid();
        }
    }

    [HttpGet("secrets/{secretId:guid}")]
    public async Task<IActionResult> RetrieveSecret(Guid tenantId, Guid secretId, CancellationToken ct)
    {
        try
        {
            return Ok(await vault.RetrieveSecretAsync(tenantId, secretId, ct));
        }
        catch (VaultSecretNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (CryptographicException)
        {
            return Forbid();
        }
    }

    [HttpGet("secrets/{secretId:guid}/metadata")]
    public async Task<IActionResult> GetSecretMetadata(Guid tenantId, Guid secretId, CancellationToken ct)
    {
        _ = tenantId;
        var metadata = await db.VaultSecrets
            .AsNoTracking()
            .Where(s => s.Id == secretId)
            .Select(s => new VaultSecretMetadataResponse(
                s.Id,
                s.Name,
                s.TargetType,
                s.KeyVersion,
                s.SecretVersion,
                s.NextRotationAtUtc,
                s.UpdatedAtUtc))
            .FirstOrDefaultAsync(ct);

        return metadata is null ? NotFound() : Ok(metadata);
    }

    [HttpPost("secrets/{secretId:guid}/rotate")]
    public async Task<IActionResult> RotateSecret(
        Guid tenantId,
        Guid secretId,
        [FromBody] RotateSecretRequest? request,
        CancellationToken ct)
    {
        try
        {
            return Ok(await rotation.RotateSecretAsync(tenantId, secretId, request, ct));
        }
        catch (VaultSecretNotFoundException ex)
        {
            return NotFound(new { error = ex.Message });
        }
        catch (SecretRotationInProgressException ex)
        {
            return Conflict(new { error = ex.Message });
        }
    }

    [HttpPost("kek/rotate")]
    public async Task<IActionResult> RotateKek(Guid tenantId, CancellationToken ct) =>
        Ok(await rotation.RotateTenantKekAsync(tenantId, ct));
}
