using Portcullis.Shared.Tenancy;

if (args.Length == 0 || !Enum.TryParse<PortcullisService>(args[0], ignoreCase: true, out var service))
{
    Console.Error.WriteLine("Usage: Portcullis.Migrator <Identity|Policy|Vault|Pam|Audit>");
    return 1;
}

Console.WriteLine($"Portcullis.Migrator initialized for service '{service}'. Wire MySQL DbContext executor in service host.");
return 0;
