using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Interfaces;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Infrastructure.Persistence;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<PolicyDbContext>(options =>
    options.UseInMemoryDatabase("portcullis_policy_dev"));

builder.Services.AddScoped<IPolicyDecisionPoint, PolicyDecisionService>();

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

app.Run();

public partial class Program;
