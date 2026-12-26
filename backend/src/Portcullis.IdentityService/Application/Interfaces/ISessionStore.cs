using Portcullis.IdentityService.Application.DTOs;

namespace Portcullis.IdentityService.Application.Interfaces;

public interface ISessionStore
{
    Task<SessionRecord> CreateAsync(Guid tenantId, Guid userId, bool mfaVerified, CancellationToken ct);
    Task<SessionRecord?> GetAsync(Guid tenantId, string sessionId, CancellationToken ct);
    Task MarkMfaVerifiedAsync(Guid tenantId, string sessionId, CancellationToken ct);
    Task RevokeAsync(Guid tenantId, string sessionId, CancellationToken ct);
}
