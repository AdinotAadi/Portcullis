using System.Collections.Concurrent;
using Portcullis.PamProxyService.Application.DTOs;
using Portcullis.PamProxyService.Application.Interfaces;

namespace Portcullis.PamProxyService.Infrastructure.Audit;

/// <summary>
/// In-memory JIT audit sink for local development and automated verification.
/// </summary>
public sealed class InMemoryJitAuditEmitter : IJitAuditEmitter
{
    private readonly ConcurrentQueue<JitAuditEvent> _events = new();

    public IReadOnlyCollection<JitAuditEvent> Events => _events.ToArray();

    public Task EmitAsync(JitAuditEvent auditEvent, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        _events.Enqueue(auditEvent);
        return Task.CompletedTask;
    }
}
