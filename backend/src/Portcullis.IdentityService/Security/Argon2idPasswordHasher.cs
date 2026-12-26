using System.Security.Cryptography;
using System.Text;
using Konscious.Security.Cryptography;

namespace Portcullis.IdentityService.Security;

public interface IPasswordHasher
{
    string HashPassword(string password);
    bool VerifyPassword(string password, string encodedHash);
}

/// <summary>
/// OWASP-aligned Argon2id password hasher producing standard PHC strings.
/// </summary>
public sealed class Argon2idPasswordHasher : IPasswordHasher
{
    private const int SaltSizeBytes = 16;
    private const int HashSizeBytes = 32;
    private const int MemorySizeKiB = 19456; // 19 MiB (OWASP minimum recommendation)
    private const int Iterations = 2;
    private const int DegreeOfParallelism = 1;

    public string HashPassword(string password)
    {
        ArgumentException.ThrowIfNullOrEmpty(password);

        var salt = RandomNumberGenerator.GetBytes(SaltSizeBytes);
        var hash = ComputeHash(password, salt, MemorySizeKiB, Iterations, DegreeOfParallelism);

        return $"$argon2id$v=19$m={MemorySizeKiB},t={Iterations},p={DegreeOfParallelism}${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}";
    }

    public bool VerifyPassword(string password, string encodedHash)
    {
        if (string.IsNullOrEmpty(password) || string.IsNullOrWhiteSpace(encodedHash))
        {
            return false;
        }

        var parts = encodedHash.Split('$', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length != 5 || parts[0] != "argon2id" || parts[1] != "v=19")
        {
            return false;
        }

        if (!TryParseParameters(parts[2], out var memoryKiB, out var iterations, out var parallelism))
        {
            return false;
        }

        byte[] salt;
        byte[] expectedHash;
        try
        {
            salt = Convert.FromBase64String(parts[3]);
            expectedHash = Convert.FromBase64String(parts[4]);
        }
        catch (FormatException)
        {
            return false;
        }

        var actualHash = ComputeHash(password, salt, memoryKiB, iterations, parallelism, expectedHash.Length);
        return CryptographicOperations.FixedTimeEquals(actualHash, expectedHash);
    }

    private static byte[] ComputeHash(
        string password,
        byte[] salt,
        int memoryKiB,
        int iterations,
        int parallelism,
        int outputLength = HashSizeBytes)
    {
        var passwordBytes = Encoding.UTF8.GetBytes(password);
        using var argon2 = new Argon2id(passwordBytes)
        {
            Salt = salt,
            MemorySize = memoryKiB,
            Iterations = iterations,
            DegreeOfParallelism = parallelism
        };
        return argon2.GetBytes(outputLength);
    }

    private static bool TryParseParameters(string paramSection, out int memoryKiB, out int iterations, out int parallelism)
    {
        memoryKiB = 0;
        iterations = 0;
        parallelism = 0;

        foreach (var kv in paramSection.Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = kv.Split('=', 2);
            if (pair.Length != 2 || !int.TryParse(pair[1], out var val) || val <= 0)
            {
                return false;
            }

            switch (pair[0])
            {
                case "m": memoryKiB = val; break;
                case "t": iterations = val; break;
                case "p": parallelism = val; break;
                default: return false;
            }
        }

        return memoryKiB > 0 && iterations > 0 && parallelism > 0;
    }
}
