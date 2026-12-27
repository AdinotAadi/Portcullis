namespace Portcullis.IdentityService.Application.DTOs;

/// <summary>
/// HTTP request to verify an enrolled TOTP MFA code for an active pre-MFA session.
/// </summary>
public sealed record MfaVerifyRequest(Guid TenantId, string SessionId, Guid UserId, string Code);
