using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Audit;
using Portcullis.PamProxyService.Infrastructure.Persistence;
using Portcullis.PamProxyService.Infrastructure.Proxy;
using Portcullis.PamProxyService.Infrastructure.Vault;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<PamDbContext>(_ => { });
builder.Services.AddSingleton<IJitAuditEmitter, InMemoryJitAuditEmitter>();
builder.Services.AddSingleton<IVaultSecretReader, InMemoryVaultSecretReader>();
builder.Services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.Ssh));
builder.Services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.Database));
builder.Services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.Cloud));
builder.Services.AddSingleton<ITargetProxyAdapter>(_ => new TargetProxyAdapter(PamTargetType.WebApp));
builder.Services.AddScoped<JitAccessService>();
builder.Services.AddScoped<PamSessionService>();

var app = builder.Build();

app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = "pam-proxy" }));

app.MapPost("/api/pam/jit/requests", async (
    SubmitJitRequest request,
    JitAccessService jit,
    CancellationToken ct) =>
{
    try
    {
        var created = await jit.SubmitRequestAsync(request, ct);
        return Results.Created($"/api/pam/jit/requests/{created.Id}", created);
    }
    catch (InvalidJitStateException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapPost("/api/pam/jit/requests/{requestId:guid}/approve", async (
    Guid requestId,
    Guid approverId,
    JitAccessService jit,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await jit.ApproveRequestAsync(requestId, approverId, ct));
    }
    catch (JitRequestNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (SelfApprovalNotAllowedException)
    {
        return Results.Forbid();
    }
    catch (InvalidJitStateException ex)
    {
        return Results.Conflict(new { error = ex.Message });
    }
});

app.MapPost("/api/pam/jit/break-glass", async (
    BreakGlassRequest request,
    JitAccessService jit,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await jit.InvokeBreakGlassAsync(request, ct));
    }
    catch (InvalidJitStateException ex)
    {
        return Results.BadRequest(new { error = ex.Message });
    }
});

app.MapPost("/api/pam/jit/requests/{requestId:guid}/revoke", async (
    Guid requestId,
    Guid actorId,
    JitAccessService jit,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await jit.RevokeRequestAsync(requestId, actorId, ct));
    }
    catch (JitRequestNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (InvalidJitStateException ex)
    {
        return Results.Conflict(new { error = ex.Message });
    }
});

app.MapPost("/api/pam/sessions", async (
    OpenSessionRequest request,
    PamSessionService sessions,
    CancellationToken ct) =>
{
    try
    {
        var opened = await sessions.OpenSessionAsync(request, null, ct);
        return Results.Created($"/api/pam/sessions/{opened.SessionId}", opened);
    }
    catch (JitGrantInactiveException)
    {
        return Results.Forbid();
    }
});

app.MapPost("/api/pam/sessions/{sessionId:guid}/events", async (
    Guid sessionId,
    RecordSessionEventRequest request,
    PamSessionService sessions,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await sessions.RecordEventAsync(sessionId, request, null, ct));
    }
    catch (PamSessionNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
    catch (PamSessionClosedException ex)
    {
        return Results.Conflict(new { error = ex.Message });
    }
    catch (JitGrantInactiveException)
    {
        return Results.Forbid();
    }
});

app.MapPost("/api/pam/sessions/{sessionId:guid}/close", async (
    Guid sessionId,
    PamSessionService sessions,
    CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await sessions.CloseSessionAsync(sessionId, "UserClosed", null, ct));
    }
    catch (PamSessionNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
});

app.MapGet("/api/pam/sessions/{sessionId:guid}/verify", async (
    Guid sessionId,
    PamSessionService sessions,
    CancellationToken ct) =>
{
    try
    {
        bool valid = await sessions.VerifyRecordingIntegrityAsync(sessionId, ct);
        return Results.Ok(new { sessionId, integrityValid = valid });
    }
    catch (PamSessionNotFoundException ex)
    {
        return Results.NotFound(new { error = ex.Message });
    }
});

app.Run();
