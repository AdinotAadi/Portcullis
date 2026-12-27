using System.Security.Cryptography;
using System.Text;
using Portcullis.AuditService.Application.Interfaces;
using Portcullis.AuditService.Domain.Entities;

namespace Portcullis.AuditService.Infrastructure.Security;

public sealed class Sha256AuditHashCalculator : IAuditHashCalculator
{
    public const string GenesisPrevHash = "0000000000000000000000000000000000000000000000000000000000000000";

    public string ComputeEntryHash(AuditLogEntity entry)
    {
        var canonical = string.Join('|',
            entry.SequenceNumber,
            entry.OccurredAtUtc.ToUniversalTime().ToString("O"),
            entry.ActorId,
            entry.DelegatorId ?? string.Empty,
            entry.EventType,
            entry.TargetResource,
            entry.Outcome.ToString(),
            entry.MetadataJson,
            entry.PrevHash);

        var hashBytes = SHA256.HashData(Encoding.UTF8.GetBytes(canonical));
        return Convert.ToHexStringLower(hashBytes);
    }
}
