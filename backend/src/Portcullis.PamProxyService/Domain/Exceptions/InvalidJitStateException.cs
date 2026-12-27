namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a JIT request transition or duration violates workflow invariants.
/// </summary>
public sealed class InvalidJitStateException(string message) : Exception(message);
