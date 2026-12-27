using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.IdentityService.Domain.Entities;

namespace Portcullis.IdentityService.Infrastructure.Persistence.Configurations;

public sealed class TotpCredentialConfiguration : IEntityTypeConfiguration<TotpCredentialEntity>
{
    public void Configure(EntityTypeBuilder<TotpCredentialEntity> entity)
    {
        entity.ToTable("totp_credentials");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.UserId).IsUnique();
        entity.Property(e => e.SecretBase32).HasMaxLength(128).IsRequired();
        entity.HasOne<UserEntity>()
            .WithMany()
            .HasForeignKey(e => e.UserId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
