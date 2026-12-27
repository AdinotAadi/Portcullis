extern alias IdentitySvc;

using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using IdentityDto = IdentitySvc::Portcullis.IdentityService.Application.DTOs;
using IdentityServices = IdentitySvc::Portcullis.IdentityService.Application.Services;
using Portcullis.PolicyService.Application.DTOs;
using Portcullis.PolicyService.Application.Services;
using Portcullis.PolicyService.Domain.Entities;
using Portcullis.PolicyService.Domain.Enums;
using Portcullis.PolicyService.Infrastructure.Persistence;

namespace Portcullis.Phase2.BreakTests;

public sealed class Phase2RedTeamBreakTests : IClassFixture<WebApplicationFactory<IdentitySvc::Program>>
{
    private readonly WebApplicationFactory<IdentitySvc::Program> _identityFactory;

    public Phase2RedTeamBreakTests(WebApplicationFactory<IdentitySvc::Program> identityFactory)
    {
        _identityFactory = identityFactory.WithWebHostBuilder(b => b.UseEnvironment("Testing"));
    }

    [Fact]
    public async Task EC8_PkcePlainDowngradeAttempt_IsRejectedWithBadRequest()
    {
        using var scope = _identityFactory.Services.CreateScope();
        var clientService = scope.ServiceProvider.GetRequiredService<IdentityServices.OidcClientService>();

        await clientService.RegisterClientAsync(
            new IdentityDto.OidcClientRegistrationRequest("break-spa", "BreakTest SPA", ["https://app.portcullis.io/cb"]),
            CancellationToken.None);

        using var http = _identityFactory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        var response = await http.GetAsync(
            "/oauth/authorize?client_id=break-spa&response_type=code&redirect_uri=https://app.portcullis.io/cb&scope=openid&code_challenge=plainsecret1234567890123456789012345678901234&code_challenge_method=plain");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task ACFR1_AdminRoleWithCriticalRiskContext_IsDeniedByAbacDenyOverride()
    {
        var opts = new DbContextOptionsBuilder<PolicyDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        await using var db = new PolicyDbContext(opts);

        var roleId = Guid.NewGuid();
        db.Roles.Add(new RoleEntity { Id = roleId, Name = "TenantAdmin", Description = "Admin" });
        db.RolePermissions.Add(new RolePermissionEntity { Id = Guid.NewGuid(), RoleId = roleId, ResourceType = "vault_secret", Action = "read" });
        db.RoleAssignments.Add(new RoleAssignmentEntity { Id = Guid.NewGuid(), SubjectId = "user:admin", RoleId = roleId });
        db.AbacPolicies.Add(new AbacPolicyEntity
        {
            Id = Guid.NewGuid(),
            Name = "deny-critical-risk",
            Effect = PolicyEffect.Deny,
            ResourceType = "vault_secret",
            Action = "read",
            ConditionKey = "risk",
            ConditionOperator = ConditionOperator.Equals,
            ConditionValue = "critical",
            IsEnabled = true
        });
        await db.SaveChangesAsync();

        var pdp = new PolicyDecisionService(db);
        var res = await pdp.EvaluateAsync(
            new AuthZenEvaluationRequest(
                new AuthZenSubject("user", "user:admin"),
                new AuthZenResource("vault_secret", "prod-db"),
                new AuthZenAction("read"),
                new Dictionary<string, string> { ["risk"] = "critical" }),
            CancellationToken.None);

        Assert.False(res.Decision);
    }

    [Theory]
    [InlineData("", "vault_secret", "read")]
    [InlineData("user:1' OR '1'='1", "vault_secret", "read")]
    [InlineData("user:1", "", "read")]
    public async Task EC8_MalformedOrHostileAuthZenPayload_FailsClosed(string subjectId, string resourceType, string action)
    {
        var opts = new DbContextOptionsBuilder<PolicyDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options;
        await using var db = new PolicyDbContext(opts);
        var pdp = new PolicyDecisionService(db);

        var res = await pdp.EvaluateAsync(
            new AuthZenEvaluationRequest(
                new AuthZenSubject("user", subjectId),
                new AuthZenResource(resourceType, "r1"),
                new AuthZenAction(action)),
            CancellationToken.None);

        Assert.False(res.Decision);
    }
}
