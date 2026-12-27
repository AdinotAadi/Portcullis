using Portcullis.PamProxyService.Domain.Enums;

namespace Portcullis.PamProxyService.Application.DTOs;

/// <summary>
/// Picker view of a target. It carries no address, account or secret reference.
/// </summary>
public sealed record TargetSummaryResponse(Guid Id, string Name, PamTargetType TargetType, bool IsEnabled);
