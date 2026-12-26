namespace Portcullis.IdentityService.Infrastructure.Security;

/// <summary>
/// NIST SP 800-63-4 (63B) memorized secret validator: length + breach blocklist, no arbitrary composition rules.
/// </summary>
public static class NistPasswordPolicy
{
    public const int MinLength = 12;
    public const int MaxLength = 128;

    private static readonly HashSet<string> CommonBreachedPasswords = new(StringComparer.OrdinalIgnoreCase)
    {
        "password1234",
        "123456789012",
        "qwerty123456",
        "letmein12345",
        "admin1234567",
        "welcome12345",
        "portcullis123"
    };

    public static (bool IsValid, string? Error) Validate(string? password)
    {
        if (string.IsNullOrEmpty(password))
        {
            return (false, "Password is required.");
        }

        if (password.Length < MinLength)
        {
            return (false, $"Password must be at least {MinLength} characters.");
        }

        if (password.Length > MaxLength)
        {
            return (false, $"Password must not exceed {MaxLength} characters.");
        }

        if (CommonBreachedPasswords.Contains(password.Trim()))
        {
            return (false, "Password appears in a known breach list. Choose a less common passphrase.");
        }

        return (true, null);
    }
}
