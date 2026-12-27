using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Request to append a recorded event to an active PAM session.
/// </summary>
public sealed record RecordSessionEventRequest(PamSessionEventType EventType, string PayloadText);
