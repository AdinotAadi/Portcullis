namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Request to open a credential-injected proxy session under an active JIT grant.
/// </summary>
public sealed record OpenSessionRequest(Guid TenantId, Guid JitRequestId, Guid UserId);
