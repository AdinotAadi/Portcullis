namespace Portcullis.PamProxyService.Domain.Enums;

/// <summary>
/// How access to a web application or API is granted.
/// </summary>
public enum WebAccessMode
{
    OidcElevation = 1,
    ReverseProxy = 2
}
