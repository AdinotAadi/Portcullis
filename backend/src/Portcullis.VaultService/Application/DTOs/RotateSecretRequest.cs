namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Request to rotate an existing secret's credential value and/or next rotation schedule.
/// </summary>
public sealed record RotateSecretRequest(
    string? NewPlaintextSecret = null,
    DateTimeOffset? NextRotationAtUtc = null);
