using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Application.Services;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Audit;
using Portcullis.PamProxyService.Infrastructure.Persistence;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<PamDbContext>(_ => { });
builder.Services.AddSingleton<IJitAuditEmitter, InMemoryJitAuditEmitter>();
builder.Services.AddScoped<JitAccessService>();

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

app.Run();
