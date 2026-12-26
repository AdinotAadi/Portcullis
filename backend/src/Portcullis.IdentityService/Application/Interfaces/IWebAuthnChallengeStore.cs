using Portcullis.IdentityService.Application.DTOs;

namespace Portcullis.IdentityService.Application.Interfaces;

public interface IWebAuthnChallengeStore
{
    Task<WebAuthnChallenge> IssueAsync(Guid tenantId, string purpose, string rpId, Guid? userId, CancellationToken ct);
    Task<WebAuthnChallenge?> ConsumeAsync(Guid tenantId, string purpose, string challengeId, CancellationToken ct);
}
