using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.Services;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;
using Portcullis.IdentityService.Infrastructure.Security;

namespace Portcullis.IdentityService.Tests;

public sealed class TotpMfaTests
{
    private sealed class FakeTimeProvider(DateTimeOffset initial) : TimeProvider
    {
        public DateTimeOffset Current { get; set; } = initial;
        public override DateTimeOffset GetUtcNow() => Current;
    }

    private static IdentityDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<IdentityDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N"))
            .Options;
        return new IdentityDbContext(options);
    }

    [Fact]
    public async Task EnrollAndConfirm_ValidCode_EnablesTotpAndBlocksReplay()
    {
        await using var db = CreateDb();
        var time = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero));
        var generator = new Rfc6238TotpGenerator();
        var mfa = new TotpMfaService(db, generator, time);
        var userId = Guid.NewGuid();

        var enrollment = await mfa.BeginEnrollmentAsync(userId, "alice@acme.io", CancellationToken.None);
        Assert.StartsWith("otpauth://totp/Portcullis:alice%40acme.io?secret=", enrollment.ProvisioningUri);

        var step0Code = generator.ComputeCode(enrollment.SecretBase32, Rfc6238TotpGenerator.GetTimeStep(time.Current));
        await mfa.ConfirmEnrollmentAsync(userId, step0Code, CancellationToken.None);

        // Replaying the same code in the same 30s window must fail
        await Assert.ThrowsAsync<InvalidCredentialsException>(() =>
            mfa.VerifyAsync(userId, step0Code, CancellationToken.None));

        // Next 30s step succeeds
        time.Current = time.Current.AddSeconds(30);
        var step1Code = generator.ComputeCode(enrollment.SecretBase32, Rfc6238TotpGenerator.GetTimeStep(time.Current));
        await mfa.VerifyAsync(userId, step1Code, CancellationToken.None);
    }

    [Fact]
    public async Task VerifyAsync_ClockSkewMinusOneStep_Succeeds()
    {
        await using var db = CreateDb();
        var time = new FakeTimeProvider(new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero));
        var generator = new Rfc6238TotpGenerator();
        var mfa = new TotpMfaService(db, generator, time);
        var userId = Guid.NewGuid();

        var enrollment = await mfa.BeginEnrollmentAsync(userId, "alice@acme.io", CancellationToken.None);
        var confirmCode = generator.ComputeCode(enrollment.SecretBase32, Rfc6238TotpGenerator.GetTimeStep(time.Current));
        await mfa.ConfirmEnrollmentAsync(userId, confirmCode, CancellationToken.None);

        // Advance 2 steps; client clock is 1 step behind (valid +/- 1 skew)
        time.Current = time.Current.AddSeconds(60);
        var skewedCode = generator.ComputeCode(enrollment.SecretBase32, Rfc6238TotpGenerator.GetTimeStep(time.Current) - 1);
        await mfa.VerifyAsync(userId, skewedCode, CancellationToken.None);
    }
}
