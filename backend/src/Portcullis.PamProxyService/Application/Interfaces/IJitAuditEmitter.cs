using Portcullis.PamProxyService.Application.DTOs;

namespace Portcullis.PamProxyService.Application.Interfaces;

/// <summary>
/// Emits tamper-evident JIT and Break-Glass lifecycle events to the audit pipeline.
/// </summary>
public interface IJitAuditEmitter
{
    Task EmitAsync(JitAuditEvent auditEvent, CancellationToken ct = default);
}
