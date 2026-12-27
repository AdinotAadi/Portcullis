using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Domain.Entities;

/// <summary>
/// Onboarded privileged target in &lt;tenantId&gt;_portcullis_pam (table: pam_targets).
/// </summary>
public sealed class PamTargetEntity
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public PamTargetType TargetType { get; set; }
    public string? Description { get; set; }
    public string? Host { get; set; }
    public int? Port { get; set; }
    public string? Account { get; set; }
    public Guid? VaultSecretId { get; set; }
    public string ConfigJson { get; set; } = "{}";
    public bool IsEnabled { get; set; }
    public int Version { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset CreatedAtUtc { get; set; }
    public DateTimeOffset UpdatedAtUtc { get; set; }
}
