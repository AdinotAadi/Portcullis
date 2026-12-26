namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class InvalidWebAuthnChallengeException(string message) : Exception(message);
