using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Metadata projection of a PAM proxy session (never exposes underlying vault credentials).
/// </summary>
public sealed record PamSessionResponse(
    Guid SessionId,
    Guid JitRequestId,
    Guid UserId,
    PamTargetType TargetType,
    string TargetResource,
    DateTimeOffset StartedAtUtc,
    DateTimeOffset? EndedAtUtc,
    string? TerminationReason,
    string? RecordingHashSha256);
