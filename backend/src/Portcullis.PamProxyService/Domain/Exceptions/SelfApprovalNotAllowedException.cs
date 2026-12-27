namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a requester attempts to approve their own JIT request, violating four-eyes control.
/// </summary>
public sealed class SelfApprovalNotAllowedException(Guid userId)
    : Exception($"User '{userId}' cannot approve their own JIT access request.")
{
    public Guid UserId { get; } = userId;
}
