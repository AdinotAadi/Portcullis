namespace Portcullis.PamProxyService.Domain.Enums;

/// <summary>
/// Lifecycle states for a Just-in-Time (JIT) privileged access grant.
/// </summary>
public enum JitRequestStatus
{
    Pending = 1,
    Approved = 2,
    Denied = 3,
    Expired = 4,
    Revoked = 5
}
