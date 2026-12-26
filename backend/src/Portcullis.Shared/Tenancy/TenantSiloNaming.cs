namespace Portcullis.Shared.Tenancy;

public static class TenantSiloNaming
{
    /// <summary>
    /// Builds a deterministic, SQL-safe MySQL database name from service and tenant UUID.
    /// </summary>
    public static string BuildDatabaseName(PortcullisService service, Guid tenantId)
    {
        var serviceSuffix = service switch
        {
            PortcullisService.Identity => "portcullis_identity",
            PortcullisService.Policy => "portcullis_policy",
            PortcullisService.Vault => "portcullis_vault",
            PortcullisService.Pam => "portcullis_pam",
            PortcullisService.Audit => "portcullis_audit",
            _ => throw new ArgumentOutOfRangeException(nameof(service), service, "Unsupported service.")
        };

        return $"{tenantId:N}_{serviceSuffix}";
    }
}
