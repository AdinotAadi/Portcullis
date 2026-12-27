using Portcullis.AuditService.Domain.Entities;

namespace Portcullis.AuditService.Application.Interfaces;

public interface IAuditHashCalculator
{
    string ComputeEntryHash(AuditLogEntity entry);
}
