using System.Net;
using System.Text.RegularExpressions;

namespace Portcullis.Shared.Tenancy;

public static partial class SubdomainTenantParser
{
    private static readonly Regex SlugPattern = SlugRegex();

    /// <summary>
    /// Extracts and validates the leading subdomain slug from an HTTP Host header.
    /// </summary>
    public static string ExtractSlug(string? hostHeader)
    {
        if (string.IsNullOrWhiteSpace(hostHeader))
        {
            throw new InvalidTenantHostException("Host header is required.");
        }

        var hostWithoutPort = hostHeader.Split(':', 2)[0].Trim().ToLowerInvariant();
        if (IPAddress.TryParse(hostWithoutPort, out _))
        {
            throw new InvalidTenantHostException("IP-based hosts do not carry a tenant subdomain.");
        }

        var labels = hostWithoutPort.Split('.', StringSplitOptions.RemoveEmptyEntries);
        if (labels.Length < 2)
        {
            throw new InvalidTenantHostException($"Host '{hostWithoutPort}' does not include a tenant subdomain.");
        }

        var slug = labels[0];
        if (!SlugPattern.IsMatch(slug))
        {
            throw new InvalidTenantHostException($"Tenant slug '{slug}' is invalid.");
        }

        return slug;
    }

    public static bool IsValidSlug(string? slug) =>
        !string.IsNullOrWhiteSpace(slug) && SlugPattern.IsMatch(slug);

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$", RegexOptions.CultureInvariant)]
    private static partial Regex SlugRegex();
}
