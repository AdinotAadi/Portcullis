using Portcullis.PolicyService.Domain.Enums;

namespace Portcullis.PolicyService.Domain.Entities;

public sealed class AbacPolicyEntity
{
    public Guid Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public PolicyEffect Effect { get; set; }
    public string ResourceType { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;
    public string ConditionKey { get; set; } = string.Empty;
    public ConditionOperator ConditionOperator { get; set; }
    public string ConditionValue { get; set; } = string.Empty;
    public bool IsEnabled { get; set; } = true;
}
