using Microsoft.EntityFrameworkCore;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Interfaces;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Domain.Enums;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.PolicyService.Application.Services;

public sealed class PolicyDecisionService(PolicyDbContext db, TimeProvider? timeProvider = null)
    : IPolicyDecisionPoint
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<AuthZenEvaluationResponse> EvaluateAsync(AuthZenEvaluationRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Subject.Id) ||
            string.IsNullOrWhiteSpace(request.Resource.Type) ||
            string.IsNullOrWhiteSpace(request.Action.Name))
        {
            return new AuthZenEvaluationResponse(false, "Invalid evaluation request.");
        }

        var now = _time.GetUtcNow();
        var context = request.Context ?? new Dictionary<string, string>();

        var abacPolicies = await db.AbacPolicies
            .AsNoTracking()
            .Where(p => p.IsEnabled && p.ResourceType == request.Resource.Type && p.Action == request.Action.Name)
            .ToListAsync(ct);

        var abacAllow = false;
        foreach (var policy in abacPolicies)
        {
            if (!MatchesCondition(policy, context))
            {
                continue;
            }

            if (policy.Effect == PolicyEffect.Deny)
            {
                return new AuthZenEvaluationResponse(false, $"Denied by ABAC policy '{policy.Name}'.");
            }

            abacAllow = true;
        }

        var rbacAllow = await (
            from assignment in db.RoleAssignments.AsNoTracking()
            join permission in db.RolePermissions.AsNoTracking() on assignment.RoleId equals permission.RoleId
            where assignment.SubjectId == request.Subject.Id
                  && (assignment.ExpiresAtUtc == null || assignment.ExpiresAtUtc > now)
                  && permission.ResourceType == request.Resource.Type
                  && permission.Action == request.Action.Name
            select permission.Id
        ).AnyAsync(ct);

        if (rbacAllow || abacAllow)
        {
            return new AuthZenEvaluationResponse(true, rbacAllow ? "Allowed by RBAC role." : "Allowed by ABAC policy.");
        }

        return new AuthZenEvaluationResponse(false, "Default deny: no matching policy or role permission.");
    }

    private static bool MatchesCondition(AbacPolicyEntity policy, IReadOnlyDictionary<string, string> context)
    {
        if (!context.TryGetValue(policy.ConditionKey, out var actualValue))
        {
            return false;
        }

        return policy.ConditionOperator switch
        {
            ConditionOperator.Equals => string.Equals(actualValue, policy.ConditionValue, StringComparison.OrdinalIgnoreCase),
            ConditionOperator.NotEquals => !string.Equals(actualValue, policy.ConditionValue, StringComparison.OrdinalIgnoreCase),
            ConditionOperator.In => policy.ConditionValue
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Contains(actualValue, StringComparer.OrdinalIgnoreCase),
            _ => false
        };
    }
}
