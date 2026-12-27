namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a target definition fails validation.
/// </summary>
public sealed class InvalidTargetException(string message) : Exception(message);
