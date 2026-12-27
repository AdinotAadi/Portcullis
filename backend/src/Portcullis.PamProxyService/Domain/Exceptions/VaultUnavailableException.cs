namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when VaultService cannot answer a secret lookup.
/// </summary>
public sealed class VaultUnavailableException(string message) : Exception(message);
