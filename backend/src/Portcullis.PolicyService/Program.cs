using Portcullis.PolicyService;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddPolicyService(builder.Configuration);

var app = builder.Build();
app.MapControllers();

app.Run();
