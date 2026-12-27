using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Domain.Enums;
using Portcullis.PolicyService.Domain.Exceptions;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Application.Services;

public sealed class AccessReviewService(PolicyDbContext db, TimeProvider? timeProvider = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<AccessReviewCampaignEntity> CreateCampaignAsync(
        string name,
        DateTimeOffset dueAtUtc,
        CancellationToken ct)
    {
        var campaign = new AccessReviewCampaignEntity
        {
            Id = Guid.NewGuid(),
            Name = name.Trim(),
            Status = AccessReviewStatus.Open,
            DueAtUtc = dueAtUtc
        };
        db.AccessReviewCampaigns.Add(campaign);

        var assignments = await db.RoleAssignments.AsNoTracking().ToListAsync(ct);
        foreach (var assignment in assignments)
        {
            db.AccessReviewItems.Add(new AccessReviewItemEntity
            {
                Id = Guid.NewGuid(),
                CampaignId = campaign.Id,
                SubjectId = assignment.SubjectId,
                RoleId = assignment.RoleId,
                Decision = ReviewDecision.Pending
            });
        }

        await db.SaveChangesAsync(ct);
        return campaign;
    }

    public async Task<AccessReviewItemEntity> DecideItemAsync(
        Guid itemId,
        string reviewerId,
        ReviewDecision decision,
        CancellationToken ct)
    {
        if (decision == ReviewDecision.Pending)
        {
            throw new ArgumentException("Decision must be Certified or Revoked.", nameof(decision));
        }

        var item = await db.AccessReviewItems.FirstOrDefaultAsync(i => i.Id == itemId, ct)
            ?? throw new ScimNotFoundException($"Access review item '{itemId}' not found.");

        item.Decision = decision;
        item.ReviewerId = reviewerId.Trim();
        item.DecidedAtUtc = _time.GetUtcNow();

        if (decision == ReviewDecision.Revoked)
        {
            var assignments = await db.RoleAssignments
                .Where(a => a.SubjectId == item.SubjectId && a.RoleId == item.RoleId)
                .ToListAsync(ct);
            db.RoleAssignments.RemoveRange(assignments);
        }

        await db.SaveChangesAsync(ct);
        return item;
    }
}
