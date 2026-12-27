using Portcullis.IdentityService;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddIdentityService(builder.Configuration, builder.Environment);

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();

app.Run();

public partial class Program;
