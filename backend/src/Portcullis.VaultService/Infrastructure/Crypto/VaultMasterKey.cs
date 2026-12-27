namespace Portcullis.VaultService.Infrastructure.Crypto;

/// <summary>
/// 256-bit key that wraps tenant KEKs. Supplied by configuration and never stored in the database.
/// </summary>
public sealed class VaultMasterKey
{
    public const string SettingName = "PORTCULLIS_VAULT_MASTER_KEY";
    private const int SizeBytes = 32;

    private readonly byte[] _key;

    public VaultMasterKey(byte[] key)
    {
        ArgumentNullException.ThrowIfNull(key);
        if (key.Length != SizeBytes)
        {
            throw new InvalidOperationException($"{SettingName} must be {SizeBytes} bytes.");
        }

        _key = key.ToArray();
    }

    public ReadOnlySpan<byte> Bytes => _key;

    public static VaultMasterKey FromBase64(string value)
    {
        Span<byte> buffer = stackalloc byte[SizeBytes + 1];
        if (!Convert.TryFromBase64String(value, buffer, out int written) || written != SizeBytes)
        {
            throw new InvalidOperationException($"{SettingName} must be a base64 value of {SizeBytes} bytes.");
        }

        return new VaultMasterKey(buffer[..written].ToArray());
    }
}
