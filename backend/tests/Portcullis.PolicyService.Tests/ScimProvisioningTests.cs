using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Domain.Exceptions;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Tests;

public sealed class ScimProvisioningTests
{
    private static PolicyDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<PolicyDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new PolicyDbContext(options);
    }

    [Fact]
    public async Task CreateAndGetUser_ValidScimPayload_PersistsAndReturnsCoreSchema()
    {
        await using var db = CreateDb();
        var scim = new ScimProvisioningService(db);

        var created = await scim.CreateUserAsync(
            new ScimUserRequest("hr-emp-101", "Alice@Acme.io", "Alice Smith", "Engineering"),
            CancellationToken.None);

        var fetched = await scim.GetUserAsync(created.Id, CancellationToken.None);

        Assert.Equal("alice@acme.io", fetched.UserName);
        Assert.Equal("Engineering", fetched.Department);
        Assert.Contains("urn:ietf:params:scim:schemas:core:2.0:User", fetched.Schemas);
    }

    [Fact]
    public async Task CreateUser_DuplicateExternalIdOrUserName_ThrowsScimConflictException()
    {
        await using var db = CreateDb();
        var scim = new ScimProvisioningService(db);

        await scim.CreateUserAsync(
            new ScimUserRequest("hr-emp-101", "alice@acme.io", "Alice", "Engineering"),
            CancellationToken.None);

        await Assert.ThrowsAsync<ScimConflictException>(() =>
            scim.CreateUserAsync(
                new ScimUserRequest("hr-emp-101", "other@acme.io", "Other", "Engineering"),
                CancellationToken.None));

        await Assert.ThrowsAsync<ScimConflictException>(() =>
            scim.CreateUserAsync(
                new ScimUserRequest("hr-emp-999", "ALICE@acme.io", "Alice Dup", "Engineering"),
                CancellationToken.None));
    }

    [Fact]
    public async Task CreateGroup_WithMembers_PersistsGroupAndMembers()
    {
        await using var db = CreateDb();
        var scim = new ScimProvisioningService(db);

        var u1 = await scim.CreateUserAsync(new ScimUserRequest("e1", "u1@acme.io", "U1", "Eng"), CancellationToken.None);
        var group = await scim.CreateGroupAsync(
            new ScimGroupRequest("hr-grp-eng", "Engineering", [u1.Id]),
            CancellationToken.None);

        Assert.Single(group.MemberUserIds);
        Assert.Equal(u1.Id, group.MemberUserIds[0]);
        Assert.Contains("urn:ietf:params:scim:schemas:core:2.0:Group", group.Schemas);
    }
}
