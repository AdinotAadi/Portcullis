using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Portcullis.IdentityService.Application.Interfaces;
using Portcullis.IdentityService.Domain.Exceptions;

namespace Portcullis.IdentityService.Infrastructure.Security;

/// <summary>
/// Verifies W3C WebAuthn clientDataJSON, rpIdHash, user-present flag, signCount, and ECDSA P-256 signatures.
/// </summary>
public sealed class EcdsaWebAuthnSignatureVerifier : IWebAuthnSignatureVerifier
{
    public uint ExtractAndValidateAuthenticatorData(string authenticatorDataBase64Url, string expectedRpId)
    {
        var authData = WebEncoders.Base64UrlDecode(authenticatorDataBase64Url);
        if (authData.Length < 37)
        {
            throw new InvalidWebAuthnChallengeException("Authenticator data is too short.");
        }

        var expectedRpIdHash = SHA256.HashData(Encoding.UTF8.GetBytes(expectedRpId));
        if (!CryptographicOperations.FixedTimeEquals(authData.AsSpan(0, 32), expectedRpIdHash))
        {
            throw new InvalidWebAuthnChallengeException("Relying Party ID hash mismatch.");
        }

        var flags = authData[32];
        const byte userPresentBit = 0x01;
        if ((flags & userPresentBit) == 0)
        {
            throw new InvalidWebAuthnChallengeException("User presence flag is not set.");
        }

        return BinaryPrimitives.ReadUInt32BigEndian(authData.AsSpan(33, 4));
    }

    public void ValidateClientData(
        string clientDataJsonBase64Url,
        string expectedType,
        string expectedChallengeBase64Url,
        string expectedOrigin)
    {
        var jsonBytes = WebEncoders.Base64UrlDecode(clientDataJsonBase64Url);
        using var doc = JsonDocument.Parse(jsonBytes);
        var root = doc.RootElement;

        var actualType = root.GetProperty("type").GetString();
        var actualChallenge = root.GetProperty("challenge").GetString();
        var actualOrigin = root.GetProperty("origin").GetString();

        if (!string.Equals(actualType, expectedType, StringComparison.Ordinal))
        {
            throw new InvalidWebAuthnChallengeException($"Unexpected clientData type '{actualType}'.");
        }

        if (!string.Equals(actualChallenge, expectedChallengeBase64Url, StringComparison.Ordinal))
        {
            throw new InvalidWebAuthnChallengeException("WebAuthn challenge mismatch.");
        }

        if (!string.Equals(actualOrigin, expectedOrigin, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidWebAuthnChallengeException($"Origin mismatch: '{actualOrigin}'.");
        }
    }

    public bool VerifyAssertionSignature(
        string publicKeySpkiBase64,
        string authenticatorDataBase64Url,
        string clientDataJsonBase64Url,
        string signatureBase64Url)
    {
        var authData = WebEncoders.Base64UrlDecode(authenticatorDataBase64Url);
        var clientDataJson = WebEncoders.Base64UrlDecode(clientDataJsonBase64Url);
        var clientDataHash = SHA256.HashData(clientDataJson);

        var signedPayload = new byte[authData.Length + clientDataHash.Length];
        authData.CopyTo(signedPayload, 0);
        clientDataHash.CopyTo(signedPayload, authData.Length);

        var signature = WebEncoders.Base64UrlDecode(signatureBase64Url);
        var spkiBytes = Convert.FromBase64String(publicKeySpkiBase64);

        using var ecdsa = ECDsa.Create();
        ecdsa.ImportSubjectPublicKeyInfo(spkiBytes, out _);
        return ecdsa.VerifyData(signedPayload, signature, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
    }
}
