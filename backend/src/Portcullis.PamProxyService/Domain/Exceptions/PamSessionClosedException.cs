namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when an operation targets a PAM session that has already been closed.
/// </summary>
public sealed class PamSessionClosedException(Guid sessionId)
    : Exception($"PAM session '{sessionId}' is already closed.")
{
    public Guid SessionId { get; } = sessionId;
}
