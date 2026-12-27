namespace Portcullis.IdentityService.Domain.Enums;

/// <summary>
/// Categories of non-human identities registered in a tenant silo.
/// </summary>
public enum WorkloadKind
{
    Service = 1,
    CiRunner = 2,
    AiAgent = 3
}
