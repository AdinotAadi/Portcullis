using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class AccessReviewItemConfiguration : IEntityTypeConfiguration<AccessReviewItemEntity>
{
    public void Configure(EntityTypeBuilder<AccessReviewItemEntity> entity)
    {
        entity.ToTable("access_review_items");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.SubjectId);
        entity.HasIndex(e => new { e.CampaignId, e.Decision });
        entity.Property(e => e.SubjectId).HasMaxLength(128).IsRequired();
        entity.Property(e => e.ReviewerId).HasMaxLength(128);
        entity.HasOne<AccessReviewCampaignEntity>()
            .WithMany()
            .HasForeignKey(e => e.CampaignId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
