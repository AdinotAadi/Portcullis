namespace Portcullis.VaultService.Domain.Enums;

/// <summary>
/// Supported credential target categories stored in the per-tenant vault.
/// </summary>
public enum VaultTargetType
{
    Ssh = 1,
    Database = 2,
    Cloud = 3,
    WebApp = 4
}
