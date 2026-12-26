namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class InvalidCredentialsException() : Exception("Invalid credentials or MFA.");
