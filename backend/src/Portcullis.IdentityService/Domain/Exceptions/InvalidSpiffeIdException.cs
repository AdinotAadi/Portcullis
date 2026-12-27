namespace Portcullis.IdentityService.Domain.Exceptions;

/// <summary>
/// Raised when a SPIFFE ID is malformed or violates the expected tenant trust domain.
/// </summary>
public sealed class InvalidSpiffeIdException(string spiffeId)
    : Exception($"SPIFFE ID '{spiffeId}' is invalid for the target tenant trust domain.")
{
    public string SpiffeId { get; } = spiffeId;
}
