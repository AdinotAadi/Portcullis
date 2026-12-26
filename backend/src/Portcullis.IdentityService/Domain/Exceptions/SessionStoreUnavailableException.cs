namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class SessionStoreUnavailableException(string message, Exception? inner = null)
    : Exception(message, inner);
