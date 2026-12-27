using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.IdentityService.Domain.Entities;

namespace Portcullis.IdentityService.Infrastructure.Persistence.Configurations;

public sealed class WebAuthnCredentialConfiguration : IEntityTypeConfiguration<WebAuthnCredentialEntity>
{
    public void Configure(EntityTypeBuilder<WebAuthnCredentialEntity> entity)
    {
        entity.ToTable("webauthn_credentials");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.CredentialId).IsUnique();
        entity.HasIndex(e => e.UserId);
        entity.Property(e => e.CredentialId).HasMaxLength(512).IsRequired();
        entity.Property(e => e.PublicKeySpkiBase64).HasMaxLength(1024).IsRequired();
        entity.Property(e => e.RpId).HasMaxLength(253).IsRequired();
        entity.Property(e => e.DeviceName).HasMaxLength(128).IsRequired();
        entity.HasOne<UserEntity>()
            .WithMany()
            .HasForeignKey(e => e.UserId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}
