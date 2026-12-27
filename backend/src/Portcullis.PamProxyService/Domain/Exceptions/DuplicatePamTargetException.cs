namespace Portcullis.PamProxyService.Domain.Exceptions;

/// <summary>
/// Raised when a target name is already in use.
/// </summary>
public sealed class DuplicatePamTargetException(string name) : Exception($"A target named '{name}' already exists.");
