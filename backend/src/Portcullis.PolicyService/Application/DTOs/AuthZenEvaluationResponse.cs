namespace Portcullis.PolicyService.Application.DTOs;

public sealed record AuthZenEvaluationResponse(bool Decision, string Reason);
