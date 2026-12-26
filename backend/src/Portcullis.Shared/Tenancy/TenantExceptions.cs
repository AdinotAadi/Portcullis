namespace Portcullis.Shared.Tenancy;

public sealed class InvalidTenantHostException(string message) : Exception(message);

public sealed class TenantNotFoundException(string message) : Exception(message);

public sealed class TenantSuspendedException(string message) : Exception(message);

public sealed class TenantMismatchException(string message) : Exception(message);

public sealed class DuplicateTenantException(string message) : Exception(message);
