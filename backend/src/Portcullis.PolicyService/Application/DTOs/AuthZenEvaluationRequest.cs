namespace Portcullis.PolicyService.Application.DTOs;

public sealed record AuthZenEvaluationRequest(
    AuthZenSubject Subject,
    AuthZenResource Resource,
    AuthZenAction Action,
    IReadOnlyDictionary<string, string>? Context = null);
