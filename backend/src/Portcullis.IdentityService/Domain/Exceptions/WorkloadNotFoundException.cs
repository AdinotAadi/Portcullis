namespace Portcullis.IdentityService.Domain.Exceptions;

/// <summary>
/// Raised when a non-human workload identity cannot be found or is inactive.
/// </summary>
public sealed class WorkloadNotFoundException(Guid workloadId)
    : Exception($"Workload identity '{workloadId}' was not found or is inactive.")
{
    public Guid WorkloadId { get; } = workloadId;
}
