using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Entities;
using Portcullis.IdentityService.Domain.Enums;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;

namespace Portcullis.IdentityService.Application.Services;

public sealed class UserRegistrationService(IdentityDbContext db, IPasswordHasher passwordHasher)
{
    public async Task<UserEntity> RegisterAsync(string email, string displayName, string password, CancellationToken ct)
    {
        var trimmedEmail = email.Trim();
        var normalizedEmail = trimmedEmail.ToUpperInvariant();

        if (string.IsNullOrWhiteSpace(trimmedEmail) || !trimmedEmail.Contains('@'))
        {
            throw new ArgumentException("A valid email address is required.", nameof(email));
        }

        var (isValid, error) = NistPasswordPolicy.Validate(password);
        if (!isValid)
        {
            throw new WeakPasswordException(error!);
        }

        if (await db.Users.AnyAsync(u => u.NormalizedEmail == normalizedEmail, ct))
        {
            throw new DuplicateUserException($"User '{trimmedEmail}' already exists in this tenant.");
        }

        var now = DateTimeOffset.UtcNow;
        var user = new UserEntity
        {
            Id = Guid.NewGuid(),
            Email = trimmedEmail,
            NormalizedEmail = normalizedEmail,
            DisplayName = string.IsNullOrWhiteSpace(displayName) ? trimmedEmail : displayName.Trim(),
            PasswordHash = passwordHasher.HashPassword(password),
            Status = UserStatus.Active,
            CreatedAt = now,
            UpdatedAt = now
        };

        db.Users.Add(user);
        await db.SaveChangesAsync(ct);
        return user;
    }
}
