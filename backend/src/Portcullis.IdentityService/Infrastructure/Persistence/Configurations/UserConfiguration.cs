using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Portcullis.IdentityService.Domain.Entities;

namespace Portcullis.IdentityService.Infrastructure.Persistence.Configurations;

public sealed class UserConfiguration : IEntityTypeConfiguration<UserEntity>
{
    public void Configure(EntityTypeBuilder<UserEntity> entity)
    {
        entity.ToTable("users");
        entity.HasKey(e => e.Id);
        entity.HasIndex(e => e.NormalizedEmail).IsUnique();
        entity.Property(e => e.Email).HasMaxLength(256).IsRequired();
        entity.Property(e => e.NormalizedEmail).HasMaxLength(256).IsRequired();
        entity.Property(e => e.DisplayName).HasMaxLength(128).IsRequired();
        entity.Property(e => e.PasswordHash).HasMaxLength(256).IsRequired();
    }
}
