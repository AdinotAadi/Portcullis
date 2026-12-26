using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Entities;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;

namespace Portcullis.IdentityService.Application.Services;

public sealed class TotpMfaService(
    IdentityDbContext db,
    ITotpGenerator totp,
    TimeProvider? timeProvider = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<TotpEnrollmentResult> BeginEnrollmentAsync(Guid userId, string accountEmail, CancellationToken ct)
    {
        var existing = await db.TotpCredentials.FirstOrDefaultAsync(t => t.UserId == userId, ct);
        if (existing is not null && existing.IsEnabled)
        {
            throw new InvalidOperationException("TOTP is already enabled for this user.");
        }

        var secret = totp.GenerateSecretBase32();
        if (existing is null)
        {
            db.TotpCredentials.Add(new TotpCredentialEntity
            {
                Id = Guid.NewGuid(),
                UserId = userId,
                SecretBase32 = secret,
                IsEnabled = false,
                LastUsedTimeStep = -1,
                CreatedAtUtc = _time.GetUtcNow()
            });
        }
        else
        {
            existing.SecretBase32 = secret;
            existing.IsEnabled = false;
            existing.LastUsedTimeStep = -1;
        }

        await db.SaveChangesAsync(ct);
        return new TotpEnrollmentResult(secret, totp.BuildProvisioningUri("Portcullis", accountEmail, secret));
    }

    public async Task ConfirmEnrollmentAsync(Guid userId, string code, CancellationToken ct)
    {
        var cred = await db.TotpCredentials.FirstOrDefaultAsync(t => t.UserId == userId, ct)
            ?? throw new InvalidCredentialsException();

        if (!totp.TryVerifyCode(cred.SecretBase32, code, _time.GetUtcNow(), cred.LastUsedTimeStep, out var matchedStep))
        {
            throw new InvalidCredentialsException();
        }

        cred.IsEnabled = true;
        cred.LastUsedTimeStep = matchedStep;
        await db.SaveChangesAsync(ct);
    }

    public async Task VerifyAsync(Guid userId, string code, CancellationToken ct)
    {
        var cred = await db.TotpCredentials.FirstOrDefaultAsync(t => t.UserId == userId && t.IsEnabled, ct)
            ?? throw new InvalidCredentialsException();

        if (!totp.TryVerifyCode(cred.SecretBase32, code, _time.GetUtcNow(), cred.LastUsedTimeStep, out var matchedStep))
        {
            throw new InvalidCredentialsException();
        }

        cred.LastUsedTimeStep = matchedStep;
        await db.SaveChangesAsync(ct);
    }
}
