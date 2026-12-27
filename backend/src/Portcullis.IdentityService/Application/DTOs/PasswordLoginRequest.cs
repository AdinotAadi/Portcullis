namespace Portcullis.IdentityService.Application.DTOs;

/// <summary>
/// HTTP request to authenticate a tenant user with email and Argon2id-verified password.
/// </summary>
public sealed record PasswordLoginRequest(string Email, string Password, string TenantSlug = "demo");
