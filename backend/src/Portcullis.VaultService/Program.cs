using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Portcullis.VaultService.Application.DTOs;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Application.Services;
using Portcullis.VaultService.Domain.Exceptions;
using Portcullis.VaultService.Infrastructure.Concurrency;
using Portcullis.VaultService.Infrastructure.Crypto;
using Portcullis.VaultService.Infrastructure.Persistence;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<VaultDbContext>(_ => { });
builder.Services.AddSingleton<ITenantKeyRing, InMemoryTenantKeyRing>();
builder.Services.AddSingleton<IEnvelopeCryptoProvider, AesGcmEnvelopeCryptoProvider>();
builder.Services.AddSingleton<ISecretGenerator, CryptographicSecretGenerator>();
builder.Services.AddSingleton<IRotationLockProvider, InMemoryRotationLockProvider>();
builder.Services.AddScoped<VaultSecretService>();
builder.Services.AddScoped<VaultRotationService>();

var app = builder.Build();

app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = "vault" }));

app.MapPost("/api/vault/{tenantId:guid}/secrets", async (
    Guid tenantId,
    StoreSecretRequest request,
    VaultSecretService vault,
    CancellationToken ct) =>
{
    try
    {
        var metadata = await vault.StoreSecretAsync(tenantId, request, ct);
        return Results.Created($"/api/vault/{tenantId}/secrets/{metadata.SecretId}", metadata);
    }
    catch (DuplicateVaultSecretException ex)
    {
        return Results.Conflict(new { error = ex.Message });
    }
    catch (ArgumentException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapGet("/api/vault/{tenantId:guid}/secrets/{secretId:guid}", async (
    Guid tenantId,
    Guid secretId,
    VaultSecretService vault,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await vault.RetrieveSecretAsync(tenantId, secretId, ct));
    }
    catch (VaultSecretNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (CryptographicException)
    {
        return Results.Forbid();
    }
});

app.MapPost("/api/vault/{tenantId:guid}/secrets/{secretId:guid}/rotate", async (
    Guid tenantId,
    Guid secretId,
    RotateSecretRequest? request,
    VaultRotationService rotation,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await rotation.RotateSecretAsync(tenantId, secretId, request, ct));
    }
    catch (VaultSecretNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (SecretRotationInProgressException ex)
    {
        return Results.Conflict(new { error = ex.Message });
    }
});

app.MapPost("/api/vault/{tenantId:guid}/kek/rotate", async (
    Guid tenantId,
    VaultRotationService rotation,
    CancellationToken ct) =>
{
    return Results.Ok(await rotation.RotateTenantKekAsync(tenantId, ct));
});

app.Run();
