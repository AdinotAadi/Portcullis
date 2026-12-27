namespace Portcullis.PamProxyService.Domain.Enums;

/// <summary>
/// TLS verification level for a database target.
/// </summary>
public enum DatabaseTlsMode
{
    Required = 1,
    VerifyCa = 2,
    VerifyFull = 3
}
