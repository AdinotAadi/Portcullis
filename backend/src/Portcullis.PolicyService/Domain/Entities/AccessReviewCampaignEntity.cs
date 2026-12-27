using Portcullis.PolicyService.Domain.Enums;

namespace Portcullis.PolicyService.Domain.Entities;

public sealed class AccessReviewCampaignEntity
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public AccessReviewStatus Status { get; set; } = AccessReviewStatus.Open;
    public DateTimeOffset DueAtUtc { get; set; }
}
