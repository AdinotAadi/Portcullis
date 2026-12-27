namespace Portcullis.PolicyService.Domain.Exceptions;

public sealed class ScimNotFoundException(string message) : Exception(message);
