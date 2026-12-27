using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Domain.Entities;
using Portcullis.IdentityService.Domain.Exceptions;
using Portcullis.IdentityService.Infrastructure.Persistence;

namespace Portcullis.IdentityService.Application.Services;

/// <summary>
/// Manages SPIFFE workload identities and RFC 8693 Token Exchange delegation with scope intersection and HITL gates.
/// </summary>
public sealed partial class WorkloadIdentityService(IdentityDbContext db)
{
    private static readonly HashSet<string> HitlProtectedScopes = new(StringComparer.OrdinalIgnoreCase)
    {
        "vault:secret:delete",
        "pam:break_glass",
        "policy:role:assign"
    };

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{1,62}$", RegexOptions.Compiled)]
    private static partial Regex ValidSegmentRegex();

    public async Task<WorkloadIdentityResponse> RegisterWorkloadAsync(
        RegisterWorkloadRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        string slug = NormalizeSegment(request.TenantSlug, nameof(request.TenantSlug));
        string name = NormalizeSegment(request.Name, nameof(request.Name));

        List<string> scopes = request.ScopeCeiling
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Select(s => s.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (scopes.Count == 0)
        {
            throw new ArgumentException("At least one scope ceiling entry is required.", nameof(request));
        }

        string spiffeId = $"spiffe://{slug}.portcullis.local/workload/{name}";
        var entity = new NonHumanIdentityEntity
        {
            Id = Guid.NewGuid(),
            Name = name,
            Kind = request.Kind,
            SpiffeId = spiffeId,
            CredentialType = request.CredentialType,
            ScopeCeilingCsv = string.Join(',', scopes),
            IsActive = true,
            CreatedAtUtc = DateTimeOffset.UtcNow
        };

        db.NonHumanIdentities.Add(entity);
        await db.SaveChangesAsync(ct);

        return new WorkloadIdentityResponse(
            entity.Id,
            entity.Name,
            entity.Kind,
            entity.SpiffeId,
            entity.CredentialType,
            scopes,
            entity.IsActive,
            entity.CreatedAtUtc);
    }

    public static void ValidateSpiffeIdForTenant(string spiffeId, string expectedTenantSlug)
    {
        if (string.IsNullOrWhiteSpace(spiffeId) || string.IsNullOrWhiteSpace(expectedTenantSlug))
        {
            throw new InvalidSpiffeIdException(spiffeId ?? string.Empty);
        }

        string normalizedSlug = expectedTenantSlug.Trim().ToLowerInvariant();
        string expectedPrefix = $"spiffe://{normalizedSlug}.portcullis.local/workload/";
        if (!spiffeId.StartsWith(expectedPrefix, StringComparison.Ordinal))
        {
            throw new InvalidSpiffeIdException(spiffeId);
        }

        string workloadSegment = spiffeId[expectedPrefix.Length..];
        if (!ValidSegmentRegex().IsMatch(workloadSegment))
        {
            throw new InvalidSpiffeIdException(spiffeId);
        }
    }

    public async Task<DelegatedTokenResponse> ExchangeDelegationTokenAsync(
        ExchangeDelegationTokenRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        NonHumanIdentityEntity? workload = await db.NonHumanIdentities
            .AsNoTracking()
            .FirstOrDefaultAsync(w => w.Id == request.ActorWorkloadId && w.IsActive, ct);

        if (workload is null)
        {
            throw new WorkloadNotFoundException(request.ActorWorkloadId);
        }

        ValidateSpiffeIdForTenant(workload.SpiffeId, request.TenantSlug);

        var subjectSet = new HashSet<string>(
            request.SubjectScopes.Where(s => !string.IsNullOrWhiteSpace(s)).Select(s => s.Trim()),
            StringComparer.OrdinalIgnoreCase);

        var ceilingSet = new HashSet<string>(
            workload.ScopeCeilingCsv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries),
            StringComparer.OrdinalIgnoreCase);

        List<string> requested = request.RequestedScopes
            .Where(s => !string.IsNullOrWhiteSpace(s))
            .Select(s => s.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (requested.Count == 0)
        {
            throw new ArgumentException("At least one requested scope is required.", nameof(request));
        }

        foreach (string scope in requested)
        {
            if (!subjectSet.Contains(scope) || !ceilingSet.Contains(scope))
            {
                throw new DelegationScopeViolationException(scope);
            }

            if (HitlProtectedScopes.Contains(scope) && !request.HitlApproved)
            {
                throw new HitlApprovalRequiredException(scope);
            }
        }

        DateTimeOffset now = DateTimeOffset.UtcNow;
        int ttlMinutes = Math.Clamp(request.DurationMinutes, 1, 60);

        var grant = new DelegationGrantEntity
        {
            Id = Guid.NewGuid(),
            SubjectUserId = request.SubjectUserId,
            ActorWorkloadId = workload.Id,
            ActorSpiffeId = workload.SpiffeId,
            EffectiveScopesCsv = string.Join(',', requested),
            HitlApproved = request.HitlApproved,
            ExpiresAtUtc = now.AddMinutes(ttlMinutes),
            CreatedAtUtc = now
        };

        db.DelegationGrants.Add(grant);
        await db.SaveChangesAsync(ct);

        return new DelegatedTokenResponse(
            grant.Id,
            grant.SubjectUserId,
            grant.ActorWorkloadId,
            grant.ActorSpiffeId,
            requested,
            grant.HitlApproved,
            grant.ExpiresAtUtc);
    }

    private static string NormalizeSegment(string value, string paramName)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            throw new ArgumentException("Value is required.", paramName);
        }

        string normalized = value.Trim().ToLowerInvariant();
        if (!ValidSegmentRegex().IsMatch(normalized))
        {
            throw new ArgumentException($"'{value}' must match ^[a-z0-9][a-z0-9-]{{1,62}}$.", paramName);
        }

        return normalized;
    }
}
