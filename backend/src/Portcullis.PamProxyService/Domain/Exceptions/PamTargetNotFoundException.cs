namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a target does not exist.
/// </summary>
public sealed class PamTargetNotFoundException(Guid id) : Exception($"Target '{id}' was not found.");
