using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Domain.Enums;
using Portcullis.PamProxyService.Domain.Exceptions;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Checks a target definition for its type. Unknown configuration fields are rejected, so a
/// plaintext secret cannot be stored in the configuration column.
/// </summary>
public static partial class TargetDefinitionValidator
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        Converters = { new JsonStringEnumConverter(namingPolicy: null, allowIntegerValues: false) }
    };

    public static ValidatedTarget Validate(TargetDefinitionRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        string name = Required(request.Name, "Name", 128);
        string? description = Optional(request.Description, "Description", 512);

        return request.TargetType switch
        {
            PamTargetType.Ssh => Ssh(request, name, description),
            PamTargetType.Database => Database(request, name, description),
            PamTargetType.Cloud => Cloud(request, name, description),
            PamTargetType.WebApp => WebApp(request, name, description),
            PamTargetType.CustomApi => CustomApi(request, name, description),
            _ => throw new InvalidTargetException("Unknown target type.")
        };
    }

    private static ValidatedTarget Ssh(TargetDefinitionRequest r, string name, string? description)
    {
        var config = Read<SshTargetConfig>(r.Config);
        if (!SshFingerprint().IsMatch(config.HostKeyFingerprintSha256))
        {
            throw new InvalidTargetException("The host key fingerprint must have the form 'SHA256:<43 base64 characters>'.");
        }

        return Networked(r, name, description, config);
    }

    private static ValidatedTarget Database(TargetDefinitionRequest r, string name, string? description)
    {
        var config = Read<DatabaseTargetConfig>(r.Config);
        Required(config.DatabaseName, "Database name", 64);
        return Networked(r, name, description, config);
    }

    private static ValidatedTarget Networked<T>(TargetDefinitionRequest r, string name, string? description, T config)
    {
        string host = TargetAddressGuard.Require(r.Host);
        if (r.Port is not (>= 1 and <= 65535))
        {
            throw new InvalidTargetException("Port must be between 1 and 65535.");
        }

        string account = Required(r.Account, "Account", 128);
        return Build(name, description, host, r.Port, account, RequireSecret(r), config);
    }

    private static ValidatedTarget Cloud(TargetDefinitionRequest r, string name, string? description)
    {
        var config = Read<CloudTargetConfig>(r.Config);
        Required(config.RoleIdentifier, "Role identifier", 512);
        Guid? secret = config.CredentialMode == CloudCredentialMode.TemporaryKey ? RequireSecret(r) : RejectSecret(r);
        return Build(name, description, null, null, null, secret, config);
    }

    private static ValidatedTarget WebApp(TargetDefinitionRequest r, string name, string? description)
    {
        var config = Read<WebAppTargetConfig>(r.Config);
        Required(config.Role, "Role", 128);
        return Web(r, name, description, config.Url, config.AccessMode, config);
    }

    private static ValidatedTarget CustomApi(TargetDefinitionRequest r, string name, string? description)
    {
        var config = Read<CustomApiTargetConfig>(r.Config);
        if (config.Scopes.Count == 0 || config.Scopes.Any(string.IsNullOrWhiteSpace))
        {
            throw new InvalidTargetException("At least one scope is required.");
        }

        return Web(r, name, description, config.BaseUrl, config.AccessMode, config);
    }

    private static ValidatedTarget Web<T>(
        TargetDefinitionRequest r, string name, string? description, string url, WebAccessMode mode, T config)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out Uri? uri)
            || uri.Scheme != Uri.UriSchemeHttps
            || uri.UserInfo.Length > 0)
        {
            throw new InvalidTargetException("An https URL without user information is required.");
        }

        TargetAddressGuard.Require(uri.DnsSafeHost);
        Guid? secret = mode == WebAccessMode.OidcElevation ? RejectSecret(r) : r.VaultSecretId;
        return Build(name, description, null, null, null, secret, config);
    }

    private static ValidatedTarget Build<T>(
        string name, string? description, string? host, int? port, string? account, Guid? secret, T config) =>
        new(name, description, host, port, account, secret, JsonSerializer.Serialize(config, Json));

    private static T Read<T>(JsonElement config)
    {
        try
        {
            return (config.ValueKind == JsonValueKind.Object ? config.Deserialize<T>(Json) : default)
                ?? throw new InvalidTargetException("Configuration must be a JSON object.");
        }
        catch (JsonException ex)
        {
            throw new InvalidTargetException($"Invalid configuration: {ex.Message}");
        }
    }

    private static Guid RequireSecret(TargetDefinitionRequest r) =>
        r.VaultSecretId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidTargetException("This target needs a vault secret.");

    private static Guid? RejectSecret(TargetDefinitionRequest r) =>
        r.VaultSecretId is null ? null : throw new InvalidTargetException("This access mode takes no vault secret.");

    private static string Required(string? value, string field, int maxLength) =>
        Optional(value, field, maxLength) ?? throw new InvalidTargetException($"{field} is required.");

    private static string? Optional(string? value, string field, int maxLength)
    {
        string? trimmed = string.IsNullOrWhiteSpace(value) ? null : value.Trim();
        return trimmed?.Length > maxLength
            ? throw new InvalidTargetException($"{field} must be at most {maxLength} characters.")
            : trimmed;
    }

    [GeneratedRegex("^SHA256:[A-Za-z0-9+/]{43}$")]
    private static partial Regex SshFingerprint();
}
