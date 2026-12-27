namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Structured audit event emitted for JIT and Break-Glass lifecycle transitions.
/// </summary>
public sealed record JitAuditEvent(
    string Action,
    Guid RequestId,
    Guid ActorId,
    string Severity,
    string Detail,
    DateTimeOffset OccurredAtUtc);
