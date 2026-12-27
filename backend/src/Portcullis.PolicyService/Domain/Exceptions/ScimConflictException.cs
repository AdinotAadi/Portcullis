namespace Portcullis.PolicyService.Domain.Exceptions;

public sealed class ScimConflictException(string message) : Exception(message);
