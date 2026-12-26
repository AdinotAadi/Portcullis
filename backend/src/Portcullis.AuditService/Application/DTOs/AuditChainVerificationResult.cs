namespace Portcullis.AuditService.Application.DTOs;

public sealed record AuditChainVerificationResult(
    bool IsIntact,
    long VerifiedCount,
    long? BrokenAtSequenceNumber = null,
    string? FailureReason = null);
