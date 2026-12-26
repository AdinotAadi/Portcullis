using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Entities;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;

namespace Portcullis.IdentityService.Tests;

public sealed class PasswordAndRegistrationTests
{
    private static IdentityDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new IdentityDbContext(options);
    }

    [Fact]
    public void Argon2idHasher_HashesAndVerifiesCorrectly()
    {
        var hasher = new Argon2idPasswordHasher();
        var hash = hasher.HashPassword("correct horse battery staple");

        Assert.StartsWith("$argon2id$v=19$m=19456,t=2,p=1$", hash);
        Assert.True(hasher.VerifyPassword("correct horse battery staple", hash));
        Assert.False(hasher.VerifyPassword("wrong passphrase", hash));
    }

    [Theory]
    [InlineData("")]
    [InlineData("short123")]
    [InlineData("password1234")]
    [InlineData("qwerty123456")]
    public void NistPasswordPolicy_RejectsShortAndCommonPasswords(string password)
    {
        var (isValid, error) = NistPasswordPolicy.Validate(password);
        Assert.False(isValid);
        Assert.False(string.IsNullOrWhiteSpace(error));
    }

    [Theory]
    [InlineData("correct horse battery staple")]
    [InlineData("p@ssphr4se with spaces & ünicode!")]
    public void NistPasswordPolicy_AllowsLongPassphrasesWithoutCompositionRules(string password)
    {
        var (isValid, error) = NistPasswordPolicy.Validate(password);
        Assert.True(isValid);
        Assert.Null(error);
    }

    [Fact]
    public async Task RegisterAsync_ValidUser_StoresArgon2idHashInUsersTable()
    {
        await using var db = CreateDb();
        var service = new UserRegistrationService(db, new Argon2idPasswordHasher());

        var user = await service.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        Assert.Equal("ALICE@ACME.IO", user.NormalizedEmail);
        Assert.StartsWith("$argon2id$", user.PasswordHash);
        Assert.Equal("users", db.Model.FindEntityType(typeof(UserEntity))!.GetTableName());
    }

    [Fact]
    public async Task RegisterAsync_DuplicateEmail_ThrowsDuplicateUserException()
    {
        await using var db = CreateDb();
        var service = new UserRegistrationService(db, new Argon2idPasswordHasher());

        await service.RegisterAsync("alice@acme.io", "Alice", "correct horse battery staple", CancellationToken.None);

        await Assert.ThrowsAsync<DuplicateUserException>(() =>
            service.RegisterAsync("ALICE@acme.io", "Alice 2", "another valid passphrase", CancellationToken.None));
    }

    [Fact]
    public async Task RegisterAsync_WeakPassword_ThrowsWeakPasswordException()
    {
        await using var db = CreateDb();
        var service = new UserRegistrationService(db, new Argon2idPasswordHasher());

        await Assert.ThrowsAsync<WeakPasswordException>(() =>
            service.RegisterAsync("alice@acme.io", "Alice", "password1234", CancellationToken.None));
    }
}
