using Portcullis.VaultService.Domain.Enums;

namespace Portcullis.VaultService.Application.DTOs;

/// <summary>
/// Request to encrypt and store a new secret in a tenant vault silo.
/// </summary>
public sealed record StoreSecretRequest(
    string Name,
    VaultTargetType TargetType,
    string PlaintextSecret,
    DateTimeOffset? NextRotationAtUtc = null);
