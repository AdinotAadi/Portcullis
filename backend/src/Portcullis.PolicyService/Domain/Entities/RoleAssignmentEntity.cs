namespace Portcullis.PolicyService.Domain.Entities;

public sealed class RoleAssignmentEntity
{
    public Guid Id { get; set; }
    public string SubjectId { get; set; } = string.Empty;
    public Guid RoleId { get; set; }
    public DateTimeOffset? ExpiresAtUtc { get; set; }
}
