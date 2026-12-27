using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Projection of a JIT or Break-Glass access request.
/// </summary>
public sealed record JitRequestResponse(
    Guid Id,
    Guid RequesterId,
    PamTargetType TargetType,
    string TargetResource,
    Guid VaultSecretId,
    string Justification,
    JitRequestStatus Status,
    int RequestedDurationMinutes,
    bool IsBreakGlass,
    Guid? ApproverId,
    DateTimeOffset? ApprovedAtUtc,
    DateTimeOffset? ExpiresAtUtc,
    DateTimeOffset? RevokedAtUtc,
    DateTimeOffset CreatedAtUtc);
