using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Tests;

public sealed class PamMigrationTests
{
    [Fact]
    public void Migrations_MatchTheModel()
    {
        using var db = new PamDbContextDesignTimeFactory().CreateDbContext([]);

        Assert.NotEmpty(db.Database.GetMigrations());
        Assert.False(db.Database.HasPendingModelChanges());
    }
}
