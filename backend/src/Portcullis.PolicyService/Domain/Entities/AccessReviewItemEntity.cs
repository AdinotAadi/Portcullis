using Portcullis.PolicyService.Domain.Enums;

namespace Portcullis.PolicyService.Domain.Entities;

public sealed class AccessReviewItemEntity
{
    public Guid Id { get; set; }
    public Guid CampaignId { get; set; }
    public string SubjectId { get; set; } = string.Empty;
    public Guid RoleId { get; set; }
    public ReviewDecision Decision { get; set; } = ReviewDecision.Pending;
    public string? ReviewerId { get; set; }
    public DateTimeOffset? DecidedAtUtc { get; set; }
}
