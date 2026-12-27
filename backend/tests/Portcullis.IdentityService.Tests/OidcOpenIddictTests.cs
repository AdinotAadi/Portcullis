using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Portcullis.IdentityService.Application.DTOs;
using Portcullis.IdentityService.Application.Services;

namespace Portcullis.IdentityService.Tests;

public sealed class OidcOpenIddictTests : IClassFixture<WebApplicationFactory<Program>>
{
    private readonly WebApplicationFactory<Program> _factory;

    public OidcOpenIddictTests(WebApplicationFactory<Program> factory)
    {
        _factory = factory.WithWebHostBuilder(b => b.UseEnvironment("Testing"));
    }

    [Fact]
    public async Task DiscoveryDocument_ExposesAuthorizationCodeAndPkceS256Only()
    {
        using var client = _factory.CreateClient();
        var response = await client.GetAsync("/.well-known/openid-configuration");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = doc.RootElement;

        var grants = root.GetProperty("grant_types_supported").EnumerateArray().Select(x => x.GetString()).ToList();
        Assert.Contains("authorization_code", grants);
        Assert.Contains("refresh_token", grants);
        Assert.DoesNotContain("implicit", grants);
        Assert.DoesNotContain("password", grants);

        var pkceMethods = root.GetProperty("code_challenge_methods_supported").EnumerateArray().Select(x => x.GetString()).ToList();
        Assert.Equal(["S256"], pkceMethods);
    }

    [Fact]
    public async Task AuthorizeEndpoint_WithoutPkce_IsRejectedWithBadRequest()
    {
        using var scope = _factory.Services.CreateScope();
        var clientService = scope.ServiceProvider.GetRequiredService<OidcClientService>();

        await clientService.RegisterClientAsync(
            new OidcClientRegistrationRequest("spa-client", "Portcullis SPA", ["https://app.portcullis.io/callback"]),
            CancellationToken.None);

        using var http = _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        var response = await http.GetAsync("/oauth/authorize?client_id=spa-client&response_type=code&redirect_uri=https://app.portcullis.io/callback&scope=openid");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Theory]
    [InlineData("https://*.app.portcullis.io/cb")]
    [InlineData("http://insecure.example.com/cb")]
    [InlineData("not-a-uri")]
    public async Task RegisterClientAsync_InvalidOrWildcardRedirectUri_Throws(string badUri)
    {
        using var scope = _factory.Services.CreateScope();
        var clientService = scope.ServiceProvider.GetRequiredService<OidcClientService>();

        await Assert.ThrowsAsync<ArgumentException>(() =>
            clientService.RegisterClientAsync(
                new OidcClientRegistrationRequest("bad-client", "Bad Client", [badUri]),
                CancellationToken.None));
    }
}
