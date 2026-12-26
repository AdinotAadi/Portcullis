namespace Portcullis.IdentityService.Application.Interfaces;

public interface IWebAuthnSignatureVerifier
{
    uint ExtractAndValidateAuthenticatorData(string authenticatorDataBase64Url, string expectedRpId);

    void ValidateClientData(
        string clientDataJsonBase64Url,
        string expectedType,
        string expectedChallengeBase64Url,
        string expectedOrigin);

    bool VerifyAssertionSignature(
        string publicKeySpkiBase64,
        string authenticatorDataBase64Url,
        string clientDataJsonBase64Url,
        string signatureBase64Url);
}
