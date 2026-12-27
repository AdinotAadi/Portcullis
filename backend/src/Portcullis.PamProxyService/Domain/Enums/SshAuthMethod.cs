namespace Portcullis.PamProxyService.Domain.Enums;

/// <summary>
/// Credential kind used to log in to an SSH target.
/// </summary>
public enum SshAuthMethod
{
    Password = 1,
    PrivateKey = 2
}
