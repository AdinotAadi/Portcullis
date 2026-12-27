using System.Net;
using System.Text.Json;
using Portcullis.PamProxyService.Application.Interfaces;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;
using Portcullis.Shared.Tenancy;

namespace Portcullis.PamProxyService.Infrastructure.Vault;

/// <summary>
/// Reads secret metadata from VaultService. Any failure other than "not found" fails closed.
/// </summary>
public sealed class HttpVaultSecretCatalog(HttpClient http, IConfiguration configuration) : IVaultSecretCatalog
{
    public async Task<PamTargetType?> FindTypeAsync(Guid secretId, CancellationToken ct = default)
    {
        Guid tenantId = MySqlSiloOptionsBuilder.ResolveTenantId(configuration) ?? Guid.Empty;
        try
        {
            using HttpResponseMessage response =
                await http.GetAsync($"api/vault/{tenantId}/secrets/{secretId}/metadata", ct);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return null;
            }

            response.EnsureSuccessStatusCode();
            JsonElement body = await response.Content.ReadFromJsonAsync<JsonElement>(ct);
            // VaultTargetType and PamTargetType share their numeric values.
            return (PamTargetType)body.GetProperty("targetType").GetInt32();
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException
            || (ex is TaskCanceledException && !ct.IsCancellationRequested))
        {
            throw new VaultUnavailableException("VaultService is not available. Try again later.");
        }
    }
}
