using Portcullis.PamProxyService;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddPamProxyService(builder.Configuration);

var app = builder.Build();
app.MapControllers();

app.Run();
