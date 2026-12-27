namespace Portcullis.PolicyService.Domain.Entities;

public sealed class ScimGroupMemberEntity
{
    public Guid Id { get; set; }
    public Guid GroupId { get; set; }
    public Guid UserId { get; set; }
}
