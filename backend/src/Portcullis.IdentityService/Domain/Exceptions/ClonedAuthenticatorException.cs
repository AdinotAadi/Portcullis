namespace Portcullis.IdentityService.Domain.Exceptions;

public sealed class ClonedAuthenticatorException(string credentialId)
    : Exception($"Possible cloned authenticator detected for credential '{credentialId}'.");
