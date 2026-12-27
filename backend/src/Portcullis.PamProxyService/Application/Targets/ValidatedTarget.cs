namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Normalized connection fields of a target that passed validation.
/// </summary>
public sealed record ValidatedTarget(
    string Name,
    string? Description,
    string? Host,
    int? Port,
    string? Account,
    Guid? VaultSecretId,
    string ConfigJson);
