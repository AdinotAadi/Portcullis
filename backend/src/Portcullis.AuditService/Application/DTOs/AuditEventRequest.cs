using Portcullis.AuditService.Domain.Enums;

namespace Portcullis.AuditService.Application.DTOs;

public sealed record AuditEventRequest(
    string ActorId,
    string? DelegatorId,
    string EventType,
    string TargetResource,
    AuditOutcome Outcome,
    string? MetadataJson = null);
