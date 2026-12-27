using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Application.Services;

public sealed class JmlLifecycleService(PolicyDbContext db, TimeProvider? timeProvider = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task OnJoinerAsync(string subjectId, IReadOnlyList<Guid> baselineRoleIds, CancellationToken ct)
    {
        foreach (var roleId in baselineRoleIds.Distinct())
        {
            var exists = await db.RoleAssignments
                .AsNoTracking()
                .AnyAsync(a => a.SubjectId == subjectId && a.RoleId == roleId, ct);

            if (!exists)
            {
                db.RoleAssignments.Add(new RoleAssignmentEntity
                {
                    Id = Guid.NewGuid(),
                    SubjectId = subjectId,
                    RoleId = roleId
                });
            }
        }

        await db.SaveChangesAsync(ct);
    }

    public async Task OnMoverAsync(
        string subjectId,
        IReadOnlyList<Guid> oldDepartmentRoleIds,
        IReadOnlyList<Guid> newDepartmentRoleIds,
        CancellationToken ct)
    {
        var toRemove = await db.RoleAssignments
            .Where(a => a.SubjectId == subjectId && oldDepartmentRoleIds.Contains(a.RoleId))
            .ToListAsync(ct);

        db.RoleAssignments.RemoveRange(toRemove);
        await OnJoinerAsync(subjectId, newDepartmentRoleIds, ct);
    }

    public async Task OnLeaverAsync(Guid scimUserId, string subjectId, CancellationToken ct)
    {
        var user = await db.ScimUsers.FirstOrDefaultAsync(u => u.Id == scimUserId, ct);
        if (user is not null)
        {
            user.Active = false;
            user.UpdatedAtUtc = _time.GetUtcNow();
        }

        var assignments = await db.RoleAssignments
            .Where(a => a.SubjectId == subjectId)
            .ToListAsync(ct);

        db.RoleAssignments.RemoveRange(assignments);
        await db.SaveChangesAsync(ct);
    }
}
