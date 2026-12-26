using Microsoft.EntityFrameworkCore;
using Portcullis.AuditService.Application.DTOs;
using Portcullis.AuditService.Application.Interfaces;
using Portcullis.AuditService.Infrastructure.Persistence;
using Portcullis.AuditService.Infrastructure.Security;

namespace Portcullis.AuditService.Application.Services;

public sealed class AuditChainVerifierService(AuditDbContext db, IAuditHashCalculator hashCalculator)
{
    public async Task<AuditChainVerificationResult> VerifyAsync(CancellationToken ct)
    {
        var entries = await db.AuditLogs
            .AsNoTracking()
            .OrderBy(e => e.SequenceNumber)
            .ToListAsync(ct);

        long expectedSequence = 1;
        var expectedPrevHash = Sha256AuditHashCalculator.GenesisPrevHash;

        foreach (var entry in entries)
        {
            if (entry.SequenceNumber != expectedSequence)
            {
                return new AuditChainVerificationResult(
                    false,
                    expectedSequence - 1,
                    expectedSequence,
                    $"Sequence gap or disorder: expected {expectedSequence}, found {entry.SequenceNumber}.");
            }

            if (!string.Equals(entry.PrevHash, expectedPrevHash, StringComparison.Ordinal))
            {
                return new AuditChainVerificationResult(
                    false,
                    expectedSequence - 1,
                    entry.SequenceNumber,
                    $"PrevHash mismatch at sequence {entry.SequenceNumber}.");
            }

            var recomputed = hashCalculator.ComputeEntryHash(entry);
            if (!string.Equals(entry.EntryHash, recomputed, StringComparison.Ordinal))
            {
                return new AuditChainVerificationResult(
                    false,
                    expectedSequence - 1,
                    entry.SequenceNumber,
                    $"EntryHash mismatch at sequence {entry.SequenceNumber} (row payload tampered).");
            }

            expectedPrevHash = entry.EntryHash;
            expectedSequence++;
        }

        return new AuditChainVerificationResult(true, entries.Count);
    }
}
