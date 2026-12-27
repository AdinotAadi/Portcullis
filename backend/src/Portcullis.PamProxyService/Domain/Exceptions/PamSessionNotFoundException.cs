namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a requested PAM session cannot be found.
/// </summary>
public sealed class PamSessionNotFoundException(Guid sessionId)
    : Exception($"PAM session '{sessionId}' was not found.")
{
    public Guid SessionId { get; } = sessionId;
}
