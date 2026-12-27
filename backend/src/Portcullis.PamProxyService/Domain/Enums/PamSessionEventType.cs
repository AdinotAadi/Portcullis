namespace Portcullis.PamProxyService.Domain.Enums;

/// <summary>
/// Categories of recorded privileged session events across SSH, DB, Cloud, and WebApp proxies.
/// </summary>
public enum PamSessionEventType
{
    TerminalOutput = 1,
    TerminalInput = 2,
    SqlCommand = 3,
    CloudApiCall = 4,
    HttpProxyRequest = 5
}
