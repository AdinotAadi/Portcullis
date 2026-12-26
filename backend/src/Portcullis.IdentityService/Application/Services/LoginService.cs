using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Enums;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;

namespace Portcullis.IdentityService.Application.Services;

public sealed class LoginService(
    IdentityDbContext db,
    IPasswordHasher passwordHasher,
    ISessionStore sessionStore,
    TimeProvider? timeProvider = null)
{
    public const int MaxFailedAttempts = 5;
    public static readonly TimeSpan LockoutDuration = TimeSpan.FromMinutes(15);

    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private readonly string _dummyHash = passwordHasher.HashPassword("dummy-timing-equalizer-passphrase");

    public async Task<SessionRecord> LoginWithPasswordAsync(
        Guid tenantId,
        string email,
        string password,
        CancellationToken ct)
    {
        var normalizedEmail = (email ?? string.Empty).Trim().ToUpperInvariant();
        var user = await db.Users.FirstOrDefaultAsync(u => u.NormalizedEmail == normalizedEmail, ct);

        if (user is null || user.Status != UserStatus.Active)
        {
            passwordHasher.VerifyPassword(password ?? string.Empty, _dummyHash);
            throw new InvalidCredentialsException();
        }

        var now = _time.GetUtcNow();
        if (user.LockoutEndUtc.HasValue && user.LockoutEndUtc.Value > now)
        {
            throw new AccountLockedException(user.LockoutEndUtc.Value);
        }

        if (!passwordHasher.VerifyPassword(password ?? string.Empty, user.PasswordHash))
        {
            user.FailedLoginCount++;
            user.UpdatedAt = now;
            if (user.FailedLoginCount >= MaxFailedAttempts)
            {
                user.LockoutEndUtc = now.Add(LockoutDuration);
            }

            await db.SaveChangesAsync(ct);

            if (user.LockoutEndUtc.HasValue && user.LockoutEndUtc.Value > now)
            {
                throw new AccountLockedException(user.LockoutEndUtc.Value);
            }

            throw new InvalidCredentialsException();
        }

        user.FailedLoginCount = 0;
        user.LockoutEndUtc = null;
        user.UpdatedAt = now;
        await db.SaveChangesAsync(ct);

        return await sessionStore.CreateAsync(tenantId, user.Id, mfaVerified: false, ct);
    }
}
