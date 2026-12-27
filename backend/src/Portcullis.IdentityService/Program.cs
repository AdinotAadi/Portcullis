using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Infrastructure.Oidc;
using Portcullis.IdentityService.Infrastructure.Persistence;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<IdentityDbContext>(options =>
{
    options.UseInMemoryDatabase("portcullis_identity_dev");
    options.UseOpenIddict();
});

builder.Services.AddAuthorization();
builder.Services.AddPortcullisOpenIddict(builder.Environment);
builder.Services.AddScoped<OidcClientService>();
builder.Services.AddScoped<WorkloadIdentityService>();

var app = builder.Build();

app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/healthz", () => Results.Ok(new { status = "ok", service = "identity" }));

app.Run();

public partial class Program;
