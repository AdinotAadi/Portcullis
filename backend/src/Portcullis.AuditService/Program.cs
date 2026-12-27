using Portcullis.AuditService;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddAuditService(builder.Configuration);

var app = builder.Build();
app.MapControllers();

app.Run();
