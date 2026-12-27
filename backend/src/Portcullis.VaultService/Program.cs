using Portcullis.VaultService;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddVaultService(builder.Configuration);

var app = builder.Build();
app.MapControllers();

app.Run();
