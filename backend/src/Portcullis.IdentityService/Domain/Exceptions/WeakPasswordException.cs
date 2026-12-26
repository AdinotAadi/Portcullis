namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class WeakPasswordException(string message) : Exception(message);
