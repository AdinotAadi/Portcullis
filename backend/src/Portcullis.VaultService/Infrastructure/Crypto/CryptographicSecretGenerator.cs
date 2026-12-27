using System.Security.Cryptography;
using Portcullis.VaultService.Application.Interfaces;
using Portcullis.VaultService.Domain.Enums;

namespace Portcullis.VaultService.Infrastructure.Crypto;

/// <summary>
/// Generates CSPRNG-backed replacement credentials for automated secret rotation.
/// </summary>
public sealed class CryptographicSecretGenerator : ISecretGenerator
{
    private const string PasswordAlphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+";

    public string GenerateSecret(VaultTargetType targetType)
    {
        return targetType switch
        {
            VaultTargetType.Ssh => $"ed25519:{Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))}",
            VaultTargetType.Cloud => $"ak_{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24))}",
            VaultTargetType.WebApp => $"tok_{Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))}",
            _ => RandomNumberGenerator.GetString(PasswordAlphabet, 32)
        };
    }
}
