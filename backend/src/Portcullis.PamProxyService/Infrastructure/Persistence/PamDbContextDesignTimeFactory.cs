using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Portcullis.PamProxyService.Infrastructure.Persistence;

/// <summary>
/// Used only by "dotnet ef" to scaffold migrations. It opens no connection.
/// </summary>
public sealed class PamDbContextDesignTimeFactory : IDesignTimeDbContextFactory<PamDbContext>
{
    public PamDbContext CreateDbContext(string[] args) =>
        new(new DbContextOptionsBuilder<PamDbContext>().UseMySQL("Server=design-time;Database=pam").Options);
}
