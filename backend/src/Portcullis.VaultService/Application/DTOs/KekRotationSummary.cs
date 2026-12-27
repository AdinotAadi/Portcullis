namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Summary of a zero-downtime per-tenant KEK rotation and DEK re-wrapping batch.
/// </summary>
public sealed record KekRotationSummary(
    Guid TenantId,
    int NewKeyVersion,
    int RewrappedSecretCount);
