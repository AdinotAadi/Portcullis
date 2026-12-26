namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class DuplicateUserException(string message) : Exception(message);
