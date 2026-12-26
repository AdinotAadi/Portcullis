namespace Portcullis.IdentityService.Domain.Entities;

public sealed class TotpCredentialEntity
{
    public Guid Id { get; set; }
    public Guid UserId { get; set; }
    public string SecretBase32 { get; set; } = string.Empty;
    public bool IsEnabled { get; set; }
    public long LastUsedTimeStep { get; set; } = -1;
    public DateTimeOffset CreatedAtUtc { get; set; } = DateTimeOffset.UtcNow;
}
