using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Domain.Exceptions;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Application.Services;

public sealed class ScimProvisioningService(PolicyDbContext db, TimeProvider? timeProvider = null)
{
    private const string UserSchema = "urn:ietf:params:scim:schemas:core:2.0:User";
    private const string GroupSchema = "urn:ietf:params:scim:schemas:core:2.0:Group";
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<ScimUserResponse> CreateUserAsync(ScimUserRequest request, CancellationToken ct)
    {
        var extId = request.ExternalId.Trim();
        var userName = request.UserName.Trim().ToLowerInvariant();

        if (string.IsNullOrWhiteSpace(extId) || string.IsNullOrWhiteSpace(userName))
        {
            throw new ArgumentException("ExternalId and UserName are required.");
        }

        if (await db.ScimUsers.AsNoTracking().AnyAsync(u => u.ExternalId == extId || u.UserName == userName, ct))
        {
            throw new ScimConflictException($"SCIM user with ExternalId '{extId}' or UserName '{userName}' already exists.");
        }

        var entity = new ScimUserEntity
        {
            Id = Guid.NewGuid(),
            ExternalId = extId,
            UserName = userName,
            DisplayName = string.IsNullOrWhiteSpace(request.DisplayName) ? userName : request.DisplayName.Trim(),
            Department = request.Department.Trim(),
            Active = request.Active,
            UpdatedAtUtc = _time.GetUtcNow()
        };

        db.ScimUsers.Add(entity);
        await db.SaveChangesAsync(ct);
        return ToUserResponse(entity);
    }

    public async Task<ScimUserResponse> GetUserAsync(Guid id, CancellationToken ct)
    {
        var user = await db.ScimUsers.AsNoTracking().FirstOrDefaultAsync(u => u.Id == id, ct)
            ?? throw new ScimNotFoundException($"SCIM user '{id}' not found.");
        return ToUserResponse(user);
    }

    public async Task<ScimGroupResponse> CreateGroupAsync(ScimGroupRequest request, CancellationToken ct)
    {
        var extId = request.ExternalId.Trim();
        var displayName = request.DisplayName.Trim();

        if (await db.ScimGroups.AsNoTracking().AnyAsync(g => g.ExternalId == extId || g.DisplayName == displayName, ct))
        {
            throw new ScimConflictException($"SCIM group '{displayName}' or ExternalId '{extId}' already exists.");
        }

        var group = new ScimGroupEntity
        {
            Id = Guid.NewGuid(),
            ExternalId = extId,
            DisplayName = displayName
        };
        db.ScimGroups.Add(group);

        var memberIds = request.MemberUserIds?.Distinct().ToList() ?? [];
        foreach (var userId in memberIds)
        {
            db.ScimGroupMembers.Add(new ScimGroupMemberEntity
            {
                Id = Guid.NewGuid(),
                GroupId = group.Id,
                UserId = userId
            });
        }

        await db.SaveChangesAsync(ct);
        return new ScimGroupResponse(group.Id, group.ExternalId, group.DisplayName, memberIds, [GroupSchema]);
    }

    private static ScimUserResponse ToUserResponse(ScimUserEntity u) =>
        new(u.Id, u.ExternalId, u.UserName, u.DisplayName, u.Department, u.Active, [UserSchema]);
}
