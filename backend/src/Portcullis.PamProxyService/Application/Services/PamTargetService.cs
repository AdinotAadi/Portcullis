using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Application.Targets;
using Portcullis.PamProxyService.Domain.Entities;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.PamProxyService.Infrastructure.Persistence;

namespace Portcullis.PamProxyService.Application.Services;

/// <summary>
/// Registers, changes, enables and disables onboarded targets. Targets are never deleted.
/// </summary>
public sealed class PamTargetService(PamDbContext db, IVaultSecretCatalog vault, IJitAuditEmitter auditEmitter)
{
    public async Task<IReadOnlyList<TargetSummaryResponse>> ListAsync(
        PamTargetType? type,
        bool includeDisabled,
        CancellationToken ct = default) =>
        await db.PamTargets
            .AsNoTracking()
            .Where(t => (includeDisabled || t.IsEnabled) && (type == null || t.TargetType == type))
            .OrderBy(t => t.Name)
            .Select(t => new TargetSummaryResponse(t.Id, t.Name, t.TargetType, t.IsEnabled))
            .ToListAsync(ct);

    public async Task<TargetDetailResponse> GetAsync(Guid id, CancellationToken ct = default) =>
        Map(await db.PamTargets.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id, ct)
            ?? throw new PamTargetNotFoundException(id));

    public async Task<TargetDetailResponse> RegisterAsync(TargetDefinitionRequest request, CancellationToken ct = default)
    {
        ValidatedTarget valid = TargetDefinitionValidator.Validate(request);
        await RequireFreeNameAsync(valid.Name, null, ct);
        await RequireMatchingSecretAsync(valid.VaultSecretId, request.TargetType, ct);

        DateTimeOffset now = DateTimeOffset.UtcNow;
        var entity = new PamTargetEntity
        {
            Id = Guid.NewGuid(),
            TargetType = request.TargetType,
            IsEnabled = true,
            Version = 1,
            CreatedAtUtc = now,
            UpdatedAtUtc = now
        };
        Apply(entity, valid);

        db.PamTargets.Add(entity);
        await SaveAsync(entity, ct);
        await EmitAsync("TARGET_REGISTERED", entity, ct);
        return Map(entity);
    }

    public async Task<TargetDetailResponse> UpdateAsync(
        Guid id,
        TargetDefinitionRequest request,
        CancellationToken ct = default)
    {
        PamTargetEntity entity = await FindAsync(id, ct);
        if (request.Version != entity.Version)
        {
            throw new PamTargetConflictException(id);
        }

        if (request.TargetType != entity.TargetType)
        {
            throw new InvalidTargetException("The type of a target cannot change.");
        }

        ValidatedTarget valid = TargetDefinitionValidator.Validate(request);
        await RequireFreeNameAsync(valid.Name, id, ct);
        await RequireMatchingSecretAsync(valid.VaultSecretId, entity.TargetType, ct);

        // The version binds an approval to the connection, so only connection fields move it.
        if (Connection(entity) != (valid.Host, valid.Port, valid.Account, valid.VaultSecretId)
            || !SameJson(entity.ConfigJson, valid.ConfigJson))
        {
            entity.Version++;
        }

        Apply(entity, valid);
        entity.UpdatedAtUtc = DateTimeOffset.UtcNow;
        await SaveAsync(entity, ct);
        await EmitAsync("TARGET_UPDATED", entity, ct);
        return Map(entity);
    }

    public async Task<TargetDetailResponse> SetEnabledAsync(Guid id, bool enabled, CancellationToken ct = default)
    {
        PamTargetEntity entity = await FindAsync(id, ct);
        if (entity.IsEnabled != enabled)
        {
            entity.IsEnabled = enabled;
            entity.UpdatedAtUtc = DateTimeOffset.UtcNow;
            await SaveAsync(entity, ct);
            await EmitAsync(enabled ? "TARGET_ENABLED" : "TARGET_DISABLED", entity, ct);
        }

        return Map(entity);
    }

    private async Task<PamTargetEntity> FindAsync(Guid id, CancellationToken ct) =>
        await db.PamTargets.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw new PamTargetNotFoundException(id);

    private async Task RequireFreeNameAsync(string name, Guid? ownId, CancellationToken ct)
    {
        if (await db.PamTargets.AsNoTracking().AnyAsync(t => t.Name == name && t.Id != ownId, ct))
        {
            throw new DuplicatePamTargetException(name);
        }
    }

    private async Task RequireMatchingSecretAsync(Guid? secretId, PamTargetType type, CancellationToken ct)
    {
        if (secretId is null)
        {
            return;
        }

        // The vault has no custom API category; those credentials are stored as web application secrets.
        PamTargetType expected = type == PamTargetType.CustomApi ? PamTargetType.WebApp : type;
        if (await vault.FindTypeAsync(secretId.Value, ct) != expected)
        {
            throw new InvalidTargetException("The vault secret does not exist or does not match the target type.");
        }
    }

    private async Task SaveAsync(PamTargetEntity entity, CancellationToken ct)
    {
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            throw new PamTargetConflictException(entity.Id);
        }
    }

    private Task EmitAsync(string action, PamTargetEntity entity, CancellationToken ct) =>
        // The actor is unknown until the endpoints require authentication.
        auditEmitter.EmitAsync(
            new JitAuditEvent(action, entity.Id, Guid.Empty, "INFO", entity.Name, entity.UpdatedAtUtc), ct);

    private static (string?, int?, string?, Guid?) Connection(PamTargetEntity e) =>
        (e.Host, e.Port, e.Account, e.VaultSecretId);

    // MySQL reorders the keys of a JSON column, so compare the values and not the text.
    private static bool SameJson(string left, string right) =>
        JsonNode.DeepEquals(JsonNode.Parse(left), JsonNode.Parse(right));

    private static void Apply(PamTargetEntity entity, ValidatedTarget valid)
    {
        entity.Name = valid.Name;
        entity.Description = valid.Description;
        entity.Host = valid.Host;
        entity.Port = valid.Port;
        entity.Account = valid.Account;
        entity.VaultSecretId = valid.VaultSecretId;
        entity.ConfigJson = valid.ConfigJson;
    }

    private static TargetDetailResponse Map(PamTargetEntity e) =>
        new(e.Id, e.Name, e.TargetType, e.Description, e.Host, e.Port, e.Account, e.VaultSecretId,
            JsonSerializer.Deserialize<JsonElement>(e.ConfigJson), e.IsEnabled, e.Version,
            e.CreatedAtUtc, e.UpdatedAtUtc);
}
