namespace Portcullis.IdentityService.Domain.Exceptions;

/// <summary>
/// Raised when a delegation request attempts to escalate beyond the intersection of user and agent scopes.
/// </summary>
public sealed class DelegationScopeViolationException(string scope)
    : Exception($"Requested scope '{scope}' exceeds the allowed user-agent scope intersection.")
{
    public string Scope { get; } = scope;
}
