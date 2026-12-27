using System.Net;
using System.Net.Sockets;
using Portcullis.PamProxyService.Domain.Exceptions;

namespace Portcullis.PamProxyService.Application.Targets;

/// <summary>
/// Rejects addresses that point back at the platform or at cloud metadata. Private ranges are allowed.
/// Names are not resolved here: the proxy must check the resolved address when it connects.
/// </summary>
public static class TargetAddressGuard
{
    private static readonly HashSet<string> BlockedNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "localhost", "metadata", "metadata.google.internal"
    };

    private static readonly IPAddress[] MetadataAddresses =
    [
        IPAddress.Parse("100.100.100.200"), IPAddress.Parse("fd00:ec2::254")
    ];

    public static string Require(string? host)
    {
        string value = host?.Trim().TrimEnd('.') ?? string.Empty;
        if (value.Length is 0 or > 253 || Uri.CheckHostName(value) == UriHostNameType.Unknown)
        {
            throw new InvalidTargetException("A valid host name or IP address is required.");
        }

        bool blocked = IPAddress.TryParse(value, out IPAddress? address)
            ? IsBlocked(address)
            : BlockedNames.Contains(value) || value.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase);

        return blocked ? throw new InvalidTargetException($"Host '{value}' is not allowed.") : value;
    }

    private static bool IsBlocked(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
        {
            address = address.MapToIPv4();
        }

        if (IPAddress.IsLoopback(address) || address.IsIPv6LinkLocal || address.IsIPv6Multicast
            || address.Equals(IPAddress.IPv6Any) || MetadataAddresses.Contains(address))
        {
            return true;
        }

        if (address.AddressFamily != AddressFamily.InterNetwork)
        {
            return false;
        }

        byte[] b = address.GetAddressBytes();
        // 0.0.0.0/8, 169.254.0.0/16, multicast and reserved (224.0.0.0 and above).
        return b[0] == 0 || (b[0] == 169 && b[1] == 254) || b[0] >= 224;
    }
}
