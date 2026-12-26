namespace Portcullis.IdentityService.Application.DTOs;

public sealed record WebAuthnAssertionRequest(
    string ChallengeId,
    string CredentialId,
    string ClientDataJsonBase64Url,
    string AuthenticatorDataBase64Url,
    string SignatureBase64Url,
    string ExpectedOrigin);
