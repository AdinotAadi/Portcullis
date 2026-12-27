using Portcullis.VaultService.Domain.Enums;

namespace Portcullis.VaultService.Application.Interfaces;

/// <summary>
/// Generates high-entropy replacement credentials for automated secret rotation.
/// </summary>
public interface ISecretGenerator
{
    string GenerateSecret(VaultTargetType targetType);
}
