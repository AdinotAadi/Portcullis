namespace Portcullis.PolicyService.Domain.Entities;

public sealed class RolePermissionEntity
{
    public Guid Id { get; set; }
    public Guid RoleId { get; set; }
    public string ResourceType { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;
}
