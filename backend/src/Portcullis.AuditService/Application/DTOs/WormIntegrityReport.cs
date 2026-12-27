namespace Portcullis.AuditService.Application.DTOs;

/// <summary>
/// Result of verifying local audit_logs against external WORM anchors.
/// </summary>
public sealed record WormIntegrityReport(
    bool IsValid,
    string? FailureReason,
    long ReplicatedSequence,
    long LocalMaxSequence);
