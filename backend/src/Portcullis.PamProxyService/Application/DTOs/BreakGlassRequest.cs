using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Request to invoke emergency Break-Glass access with a strict maximum TTL cap.
/// </summary>
public sealed record BreakGlassRequest(
    Guid ResponderId,
    PamTargetType TargetType,
    string TargetResource,
    Guid VaultSecretId,
    string IncidentJustification,
    int DurationMinutes);
