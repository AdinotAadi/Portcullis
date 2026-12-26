namespace Portcullis.IdentityService.Application.Interfaces;

public interface ITotpGenerator
{
    string GenerateSecretBase32();
    string BuildProvisioningUri(string issuer, string accountEmail, string secretBase32);
    string ComputeCode(string secretBase32, long timeStep);
    bool TryVerifyCode(string secretBase32, string code, DateTimeOffset utcNow, long lastUsedTimeStep, out long matchedTimeStep);
}
