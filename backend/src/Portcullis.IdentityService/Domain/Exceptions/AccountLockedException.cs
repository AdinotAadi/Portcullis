namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class AccountLockedException(DateTimeOffset lockoutEndUtc)
    : Exception($"Account is locked until {lockoutEndUtc:O}.")
{
    public DateTimeOffset LockoutEndUtc { get; } = lockoutEndUtc;
}
