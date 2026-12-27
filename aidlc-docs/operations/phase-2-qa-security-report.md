# Phase 2 QA, Red-Team Break Tests, and Security Report

Status: passed
Scope: Phase 2 Federation and Authorization (Stories #34, #35, #36)

## 1. Test and Break-Test Results

- `.NET 10` Build (`backend/Portcullis.slnx`): 0 warnings, 0 errors.
- `Portcullis.IdentityService.Tests`: 22 passed, 0 failed (includes OpenIddict discovery, `S256`-only PKCE, exact redirect URI checks).
- `Portcullis.PolicyService.Tests`: 3 passed, 0 failed (default-deny, expired role denial, ABAC Deny-overrides-Allow).
- `Portcullis.Phase2.BreakTests`: 5 passed, 0 failed (PKCE `plain` downgrade rejection, Admin + critical-risk ABAC Deny override, malformed/hostile AuthZEN fail-closed checks).

## 2. Phase 2 Attack-Path Review

| Surface | Control Verified | Evidence |
|---|---|---|
| OpenIddict (`IdentityService`) | `S256` PKCE mandatory; `plain`, `implicit`, and `password` grants removed; exact HTTPS/loopback redirect URI matching | `OidcOpenIddictTests`, `EC8_PkcePlainDowngradeAttempt` |
| AuthZEN PDP (`PolicyService`) | Default-deny; ABAC `Deny` overrides RBAC `Allow`; expired `ExpiresAtUtc` assignments ignored | `AuthZenPolicyTests`, `ACFR1_AdminRoleWithCriticalRiskContext` |
| Envoy PEP (`infra/envoy/envoy.yaml`) | `envoy.filters.http.ext_authz` with `failure_mode_allow: false` on protected API routes | `infra/envoy/envoy.yaml` |
