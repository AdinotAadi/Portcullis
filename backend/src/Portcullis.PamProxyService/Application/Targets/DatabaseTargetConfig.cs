using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Type-specific settings of a database target.
/// </summary>
public sealed record DatabaseTargetConfig(
    DatabaseEngine Engine,
    string DatabaseName,
    DatabaseTlsMode TlsMode);
