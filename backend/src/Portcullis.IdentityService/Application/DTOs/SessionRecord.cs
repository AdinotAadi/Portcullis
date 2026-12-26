namespace Portcullis.IdentityService.Application.DTOs;

public sealed record SessionRecord(
    string SessionId,
    Guid TenantId,
    Guid UserId,
    bool MfaVerified,
    DateTimeOffset CreatedAtUtc,
    DateTimeOffset MaxExpiresAtUtc);
