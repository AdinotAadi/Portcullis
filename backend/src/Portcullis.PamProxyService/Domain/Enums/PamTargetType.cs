namespace Portcullis.PamProxyService.Domain.Enums;

/// <summary>
/// Supported privileged target protocols mediated by PamProxyService.
/// </summary>
public enum PamTargetType
{
    Ssh = 1,
    Database = 2,
    Cloud = 3,
    WebApp = 4,
    CustomApi = 5
}
