using System.Text.Json;
using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Administrator view of a target.
/// </summary>
public sealed record TargetDetailResponse(
    Guid Id,
    string Name,
    PamTargetType TargetType,
    string? Description,
    string? Host,
    int? Port,
    string? Account,
    Guid? VaultSecretId,
    JsonElement Config,
    bool IsEnabled,
    int Version,
    DateTimeOffset CreatedAtUtc,
    DateTimeOffset UpdatedAtUtc);
