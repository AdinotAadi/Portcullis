namespace Portcullis.Shared.Tenancy;

/// <summary>
/// Bounded-context microservices that own per-tenant MySQL silos.
/// </summary>
public enum PortcullisService
{
    Identity,
    Policy,
    Vault,
    Pam,
    Audit
}

public enum TenantStatus
{
    Active,
    Suspended
}

public sealed record TenantSiloContext(Guid TenantId, string Slug, PortcullisService Service, string DatabaseName);
