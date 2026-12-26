namespace Portcullis.IdentityService.Application.DTOs;

public sealed record WebAuthnChallenge(
    string ChallengeId,
    string ChallengeBase64Url,
    string RpId,
    Guid? UserId,
    DateTimeOffset ExpiresAtUtc);
