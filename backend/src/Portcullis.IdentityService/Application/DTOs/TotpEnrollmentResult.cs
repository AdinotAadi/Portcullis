namespace Portcullis.IdentityService.Application.DTOs;

public sealed record TotpEnrollmentResult(string SecretBase32, string ProvisioningUri);
