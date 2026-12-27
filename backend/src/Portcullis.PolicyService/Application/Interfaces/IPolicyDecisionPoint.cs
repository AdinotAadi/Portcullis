using Portcullis.PolicyService.Application.DTOs;

namespace Portcullis.PolicyService.Application.Interfaces;

public interface IPolicyDecisionPoint
{
    Task<AuthZenEvaluationResponse> EvaluateAsync(AuthZenEvaluationRequest request, CancellationToken ct);
}
