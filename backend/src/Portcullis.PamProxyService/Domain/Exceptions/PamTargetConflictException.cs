namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a target changed since the caller read it.
/// </summary>
public sealed class PamTargetConflictException(Guid id) : Exception($"Target '{id}' changed. Read it again and retry.");
