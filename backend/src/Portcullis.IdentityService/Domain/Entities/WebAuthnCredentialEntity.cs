namespace Portcullis.IdentityService.Domain.Entities;

public sealed class WebAuthnCredentialEntity
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string CredentialId { get; set; } = string.Empty;
    public string PublicKeySpkiBase64 { get; set; } = string.Empty;
    public uint SignCount { get; set; }
    public string RpId { get; set; } = string.Empty;
    public string DeviceName { get; set; } = string.Empty;
    public DateTimeOffset CreatedAtUtc { get; set; } = DateTimeOffset.UtcNow;
}
