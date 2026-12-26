namespace Portcullis.IdentityService.Infrastructure.Sessions;

public static class SessionPolicy
{
    public static readonly TimeSpan IdleTtl = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan MaxLifetime = TimeSpan.FromHours(8);
    public const string CookieName = "portcullis_sid";

    public static string BuildRedisKey(Guid tenantId, string sessionId) =>
        $"t:{tenantId:N}:sess:{sessionId}";

    public static CookieOptions BuildCookieOptions(DateTimeOffset maxExpiresAtUtc) => new()
    {
        HttpOnly = true,
        Secure = true,
        SameSite = SameSiteMode.Lax,
        Expires = maxExpiresAtUtc,
        Path = "/"
    };
}
