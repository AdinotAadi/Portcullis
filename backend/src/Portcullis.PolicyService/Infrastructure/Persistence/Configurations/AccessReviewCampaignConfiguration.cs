using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.PolicyService.Domain.Entities;

namespace Portcullis.PolicyService.Infrastructure.Persistence.Configurations;

public sealed class AccessReviewCampaignConfiguration : IEntityTypeConfiguration<AccessReviewCampaignEntity>
{
    public void Configure(EntityTypeBuilder<AccessReviewCampaignEntity> entity)
    {
        entity.ToTable("access_review_campaigns");
        entity.HasKey(e => e.Id);
        entity.Property(e => e.Name).HasMaxLength(128).IsRequired();
    }
}
