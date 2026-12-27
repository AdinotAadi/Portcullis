using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Recorded event returned after appending to a PAM session log.
/// </summary>
public sealed record PamSessionEventResponse(
    Guid Id,
    Guid SessionId,
    long SequenceNumber,
    DateTimeOffset TimestampUtc,
    PamSessionEventType EventType,
    string PayloadText);
