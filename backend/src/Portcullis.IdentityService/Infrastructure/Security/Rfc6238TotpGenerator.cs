using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Portcullis.IdentityService.Application.Interfaces;

namespace Portcullis.IdentityService.Infrastructure.Security;

/// <summary>
/// RFC 6238 TOTP generator and verifier with +/- 1 step clock-skew tolerance and replay protection.
/// </summary>
public sealed class Rfc6238TotpGenerator : ITotpGenerator
{
    private const int SecretSizeBytes = 20;
    private const int PeriodSeconds = 30;
    private const int Digits = 6;
    private const string Base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    public static long GetTimeStep(DateTimeOffset utcNow) =>
        utcNow.ToUnixTimeSeconds() / PeriodSeconds;

    public string GenerateSecretBase32()
    {
        var bytes = RandomNumberGenerator.GetBytes(SecretSizeBytes);
        return ToBase32(bytes);
    }

    public string BuildProvisioningUri(string issuer, string accountEmail, string secretBase32)
    {
        var encodedIssuer = Uri.EscapeDataString(issuer);
        var encodedAccount = Uri.EscapeDataString(accountEmail);
        return $"otpauth://totp/{encodedIssuer}:{encodedAccount}?secret={secretBase32}&issuer={encodedIssuer}&algorithm=SHA1&digits={Digits}&period={PeriodSeconds}";
    }

    public string ComputeCode(string secretBase32, long timeStep)
    {
        var key = FromBase32(secretBase32);
        Span<byte> counter = stackalloc byte[8];
        BinaryPrimitives.WriteInt64BigEndian(counter, timeStep);

        Span<byte> hash = stackalloc byte[20];
        HMACSHA1.HashData(key, counter, hash);

        var offset = hash[^1] & 0x0F;
        var binaryCode =
            ((hash[offset] & 0x7F) << 24)
            | ((hash[offset + 1] & 0xFF) << 16)
            | ((hash[offset + 2] & 0xFF) << 8)
            | (hash[offset + 3] & 0xFF);

        var otp = binaryCode % 1_000_000;
        return otp.ToString("D6");
    }

    public bool TryVerifyCode(
        string secretBase32,
        string code,
        DateTimeOffset utcNow,
        long lastUsedTimeStep,
        out long matchedTimeStep)
    {
        matchedTimeStep = -1;
        if (string.IsNullOrWhiteSpace(code) || code.Length != Digits)
        {
            return false;
        }

        var currentStep = GetTimeStep(utcNow);
        var candidateBytes = Encoding.UTF8.GetBytes(code.Trim());

        for (long offset = -1; offset <= 1; offset++)
        {
            var step = currentStep + offset;
            if (step <= lastUsedTimeStep)
            {
                continue;
            }

            var expected = Encoding.UTF8.GetBytes(ComputeCode(secretBase32, step));
            if (CryptographicOperations.FixedTimeEquals(candidateBytes, expected))
            {
                matchedTimeStep = step;
                return true;
            }
        }

        return false;
    }

    private static string ToBase32(ReadOnlySpan<byte> data)
    {
        var sb = new StringBuilder((data.Length * 8 + 4) / 5);
        int buffer = 0, bitsLeft = 0;
        foreach (var b in data)
        {
            buffer = (buffer << 8) | b;
            bitsLeft += 8;
            while (bitsLeft >= 5)
            {
                sb.Append(Base32Alphabet[(buffer >> (bitsLeft - 5)) & 0x1F]);
                bitsLeft -= 5;
            }
        }
        if (bitsLeft > 0)
        {
            sb.Append(Base32Alphabet[(buffer << (5 - bitsLeft)) & 0x1F]);
        }
        return sb.ToString();
    }

    private static byte[] FromBase32(string base32)
    {
        var clean = base32.Trim().TrimEnd('=').ToUpperInvariant();
        var output = new List<byte>(clean.Length * 5 / 8);
        int buffer = 0, bitsLeft = 0;
        foreach (var c in clean)
        {
            var val = Base32Alphabet.IndexOf(c);
            if (val < 0)
            {
                throw new FormatException($"Invalid Base32 character '{c}'.");
            }
            buffer = (buffer << 5) | val;
            bitsLeft += 5;
            if (bitsLeft >= 8)
            {
                output.Add((byte)((buffer >> (bitsLeft - 8)) & 0xFF));
                bitsLeft -= 8;
            }
        }
        return output.ToArray();
    }
}
