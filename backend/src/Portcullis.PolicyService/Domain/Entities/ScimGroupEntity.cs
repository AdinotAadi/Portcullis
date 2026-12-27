namespace Portcullis.PolicyService.Domain.Entities;

public sealed class ScimGroupEntity
{
    public Guid Id { get; set; }
    public string ExternalId { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
}
