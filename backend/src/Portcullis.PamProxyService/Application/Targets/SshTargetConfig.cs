using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Type-specific settings of an SSH target.
/// </summary>
public sealed record SshTargetConfig(
    string HostKeyFingerprintSha256,
    SshAuthMethod AuthMethod);
