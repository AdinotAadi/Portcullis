namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a session is opened or continued using an inactive, expired, or revoked JIT grant.
/// </summary>
public sealed class JitGrantInactiveException(Guid jitRequestId)
    : Exception($"JIT grant '{jitRequestId}' is not active for this user or has expired/been revoked.")
{
    public Guid JitRequestId { get; } = jitRequestId;
}
