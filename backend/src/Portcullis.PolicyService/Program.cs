using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Interfaces;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Domain.Exceptions;
using Portcullis.PolicyService.Infrastructure.Persistence;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<PolicyDbContext>(options =>
    options.UseInMemoryDatabase("portcullis_policy_dev"));

builder.Services.AddScoped<IPolicyDecisionPoint, PolicyDecisionService>();
builder.Services.AddScoped<ScimProvisioningService>();

var app = builder.Build();

app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = "policy" }));

app.MapPost("/access/v1/evaluation", async (
    AuthZenEvaluationRequest request,
    IPolicyDecisionPoint pdp,
    CancellationToken ct) =>
{
    var result = await pdp.EvaluateAsync(request, ct);
    return Results.Ok(result);
});

app.MapPost("/scim/v2/Users", async (ScimUserRequest request, ScimProvisioningService scim, CancellationToken ct) =>
{
    try
    {
        var created = await scim.CreateUserAsync(request, ct);
        return Results.Created($"/scim/v2/Users/{created.Id}", created);
    }
    catch (ScimConflictException ex)
    {
        return Results.Conflict(new { schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:Error" }, detail = ex.Message, status = 409 });
    }
});

app.MapGet("/scim/v2/Users/{id:guid}", async (Guid id, ScimProvisioningService scim, CancellationToken ct) =>
{
    try
    {
        return Results.Ok(await scim.GetUserAsync(id, ct));
    }
    catch (ScimNotFoundException ex)
    {
        return Results.NotFound(new { schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:Error" }, detail = ex.Message, status = 404 });
    }
});

app.MapPost("/scim/v2/Groups", async (ScimGroupRequest request, ScimProvisioningService scim, CancellationToken ct) =>
{
    try
    {
        var created = await scim.CreateGroupAsync(request, ct);
        return Results.Created($"/scim/v2/Groups/{created.Id}", created);
    }
    catch (ScimConflictException ex)
    {
        return Results.Conflict(new { schemas = new[] { "urn:ietf:params:scim:api:messages:2.0:Error" }, detail = ex.Message, status = 409 });
    }
});

app.Run();

public partial class Program;
