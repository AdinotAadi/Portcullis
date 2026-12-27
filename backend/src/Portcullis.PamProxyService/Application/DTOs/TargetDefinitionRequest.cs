using System.Text.Json;
using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Request to register a target, or to replace the definition of one. Version is required for a change.
/// </summary>
public sealed record TargetDefinitionRequest(
    string Name,
    PamTargetType TargetType,
    string? Description,
    string? Host,
    int? Port,
    string? Account,
    Guid? VaultSecretId,
    JsonElement Config,
    int? Version = null);
