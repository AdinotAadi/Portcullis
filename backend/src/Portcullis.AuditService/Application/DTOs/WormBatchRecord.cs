namespace Portcullis.AuditService.Application.DTOs;

/// <summary>
/// Immutable batch descriptor anchored in the external WORM sink.
/// </summary>
public sealed record WormBatchRecord(
    long FromSequence,
    long ToSequence,
    string TerminalEntryHash,
    int EntryCount,
    DateTimeOffset SealedAtUtc);
