namespace Portcullis.IdentityService.Domain.Exceptions;

/// <summary>
/// Raised when an AI agent requests a high-risk scope without Human-in-the-Loop (HITL) approval.
/// </summary>
public sealed class HitlApprovalRequiredException(string scope)
    : Exception($"Scope '{scope}' requires explicit Human-in-the-Loop (HITL) approval for agent delegation.")
{
    public string Scope { get; } = scope;
}
