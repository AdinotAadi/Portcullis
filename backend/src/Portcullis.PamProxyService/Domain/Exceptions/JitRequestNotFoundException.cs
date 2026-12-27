namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a JIT access request ID cannot be found in the tenant PAM silo.
/// </summary>
public sealed class JitRequestNotFoundException(Guid requestId)
    : Exception($"JIT access request '{requestId}' was not found.")
{
    public Guid RequestId { get; } = requestId;
}
