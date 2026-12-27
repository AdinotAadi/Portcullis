using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Request to submit a standard four-eyes Just-in-Time access request.
/// </summary>
public sealed record SubmitJitRequest(
    Guid RequesterId,
    PamTargetType TargetType,
    string TargetResource,
    Guid VaultSecretId,
    string Justification,
    int RequestedDurationMinutes);
