namespace Portcullis.IdentityService.Application.DTOs;

public sealed record WebAuthnRegistrationRequest(
    string ChallengeId,
    string CredentialId,
    string PublicKeySpkiBase64,
    string ClientDataJsonBase64Url,
    string AuthenticatorDataBase64Url,
    string ExpectedOrigin,
    string DeviceName);
