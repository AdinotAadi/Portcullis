namespace Portcullis.IdentityService.Domain.Enums;

/// <summary>
/// Authentication mechanisms supported for non-human workload identities.
/// </summary>
public enum WorkloadCredentialType
{
    SpiffeSvid = 1,
    ClientAssertion = 2,
    ApiKeyHash = 3
}
