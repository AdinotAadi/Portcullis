# FRS: Portcullis IAM and PAM Platform

Status: draft
Requirement prefixes: FR, NFR
Source: IAM and PAM reference guide.md, frs-questions.md, frs-questions-jit.md, and frs-questions-nhi.md
Form: full

## Problem
Given: "Build an opensource IAM/PAM solution, to learn more about the industry standards, and the fundamentals of IAM/PAM products in the industry."
Restated: Engineers need a standards-compliant, open-source, multi-tenant IAM and PAM monorepo built on .NET 10 LTS, MySQL, Redis, Envoy, and React to unify authentication, authorization, identity lifecycle, credential vaulting, and Just-in-Time (JIT) privileged access across SSH, databases, cloud providers, web applications, and custom APIs.
Root cause: ASSUMPTION — Existing open-source tools split IAM (e.g., Casdoor, OpenAM) and PAM (e.g., JumpServer) into separate stacks, making it hard to study and operate an end-to-end zero-trust identity and JIT privileged access architecture in one codebase.
Affected: Platform engineers, security teams, and developers managing human and non-human identities across multi-tenant environments.
Cost of doing nothing: Fragmented identity silos, standing privileged access, inconsistent MFA/RBAC enforcement, and no unified learning reference.

| ID | Metric | Baseline | Target |
|---|---|---|---|
| SM-1 | Authentication latency (p95, password + MFA) | unknown | <= 300 ms |
| SM-2 | Policy decision latency (p95, AuthZEN PDP) | unknown | <= 25 ms |
| SM-3 | Audit log tamper-detection coverage | 0% | 100% of auth and PAM events |
| SM-4 | Standing privileged access reduction via JIT | 0% | 100% time-bound leases |

## Challenge
Steelman: Building a unified IAM/PAM platform from first principles against NIST SP 800-63-4, OAuth 2.0/OIDC (RFC 9700), SCIM, AuthZEN, and NIST SP 800-57 teaches every layer of modern identity security while eliminating standing privileges across infrastructure, databases, cloud, and apps.
Strongest objection: Implementing both full IAM and multi-target JIT PAM in one platform risks scope creep and security bugs if cryptographic or protocol primitives are hand-rolled instead of using vetted libraries (e.g., OpenIddict).

| ID | Tag | Statement | Source or owner |
|---|---|---|---|
| AS-1 | FACT | Backend uses .NET 10 LTS, MySQL, Redis, and Envoy gateway; frontends use React. | Owner architectural constraint |
| AS-2 | DECISION | OIDC/OAuth 2.0 provider will use OpenIddict rather than custom protocol code. | Owner architectural decision |
| AS-3 | ASSUMPTION | Single-region active-active MySQL + Redis deployment is sufficient for initial HA targets. | Architecture baseline |
| AS-4 | DECISION | All 6 phases and all 5 JIT target classes are specified in this full FRS, delivered incrementally by phase. | Owner answers (frs-questions.md Q1=C, frs-questions-jit.md Q1=C) |
| AS-5 | DECISION | API versioning is handled at the Envoy gateway layer; internal .NET 10 microservices expose unversioned routes. | Owner architectural decision |
| AS-6 | DECISION | Each microservice owns its own MySQL schema and EF Core migrations, executed via a dedicated pre-deploy migrator using Expand-and-Contract for zero-downtime changes. | Owner architectural decision |
| AS-7 | DECISION | Tenant data uses silo-based separation: each tenant has isolated per-service MySQL databases/schemas registered in a control-plane Tenant Registry, plus namespaced Redis keys and per-tenant Vault KEKs. | Owner architectural decision |
| AS-8 | DECISION | Frontend is a single unified React + TypeScript SPA behind Envoy with a permission-driven 9-dot App Switcher and React.lazy feature modules. | Owner architectural decision |
| AS-9 | DECISION | Engineering follows TDD (unit, integration, and E2E tests for all scenarios) plus SonarQube, VAPT scans, attack-path review, and red-team break-test events. | Owner architectural decision |

| ID | Failure story | Early warning | Mitigation |
|---|---|---|---|
| PM-1 | Custom OAuth/JWT code introduces token forgery or CSRF vulnerabilities. | Security review flags non-standard token handling. | FR-7, NFR-3 (use OpenIddict + RFC 9700) |
| PM-2 | Vault master key compromise exposes all stored privileged credentials. | Key rotation or envelope encryption is skipped. | FR-11, NFR-4 (NIST SP 800-57 envelope encryption) |
| PM-3 | Audit log is truncated or altered during an incident, destroying forensics. | Hash chain verification fails or WORM sink lags. | FR-5, FR-6 (SHA-256 chain + WORM sink) |
| PM-4 | Expired JIT lease leaves orphaned DB user, cloud IAM key, or active proxy session. | Lease reaper job fails or revocation is not atomic. | FR-13, FR-15, FR-16, FR-17 |

## Options
| ID | Option | Benefit | Cost | Risk | Reversible |
|---|---|---|---|---|---|
| OPT-A | Do nothing (study existing repos only) | Zero build effort | 0 | No hands-on architecture or .NET/React integration | Yes |
| OPT-B | Single-service monolith MVP | Faster initial setup | Low-Medium | Tight coupling between IAM, Vault, and JIT Proxies | Partial (requires later split) |
| OPT-C | Multi-tenant microservices (.NET 10 + Envoy + React) | Clean domain boundaries, independent scaling, mirrors enterprise IAM/PAM | Medium-High | Higher orchestration and operational complexity | Yes (services can be co-hosted) |

Recommended: OPT-C because it directly satisfies the monorepo microservice constraint (AS-1), isolates high-risk components (Vault, Proxies) from general auth, and supports all 6 phases and 5 JIT targets cleanly.

## Scope
- In: Multi-tenant IAM (users, password, TOTP, WebAuthn/Passkeys, Redis sessions, JWTs, OIDC/OAuth 2.0, RBAC/ABAC, SCIM 2.0, JML, access reviews), Non-Human Identities (service accounts, SPIFFE/mTLS workloads, AI Agents with RFC 8693 Token Exchange/OBO delegation and JIT human approval, OWASP NHI Top 10 ownership & secretless lifecycle), PAM (credential vault, password rotation, break-glass, JIT access with approvals for SSH, Databases via dynamic creds + protocol proxy, Cloud Providers via OIDC/SAML STS + temporary IAM keys, and Web Apps/Custom APIs via ephemeral RBAC/OIDC elevation + Envoy reverse proxy), tamper-evident audit log (MySQL hash chain + WORM sink), Envoy gateway, and a unified React SPA with a permission-driven 9-dot App Switcher.
- Won't: Custom-written OAuth/OIDC cryptography, RDP/VNC desktop protocol proxies, or mobile native apps.

## Owner decisions
| ID | Question | Decision | Source | Carried by |
|---|---|---|---|---|
| OD-1 | Q1: FRS Form and Scope | All 6 phases as a full FRS | frs-questions.md Q1 = C | FR-1, FR-7, FR-11, FR-14 |
| OD-2 | Q2: Tenancy Model | Multi-tenant (organizations/realms from day one) | frs-questions.md Q2 = B | FR-1 |
| OD-3 | Q3: Authentication Methods | Password + TOTP + WebAuthn/Passkeys | frs-questions.md Q3 = B | FR-2, FR-3 |
| OD-4 | Q4: Session and Token Model | Both opaque Redis sessions for UI and JWTs for API clients | frs-questions.md Q4 = C | FR-4, FR-7 |
| OD-5 | Q5: Audit Log Tamper-Evidence | External WORM/object storage sink in addition to MySQL | frs-questions.md Q5 = C | FR-5, FR-6 |
| OD-6 | JIT Q1: Target Priority | All five targets (SSH, DB, Cloud, Web Apps, Custom APIs) as Must | frs-questions-jit.md Q1 = C | FR-13, FR-14, FR-15, FR-16, FR-17 |
| OD-7 | JIT Q2: Database Mechanism | Both Vault dynamic DB credentials and DB protocol proxy recording | frs-questions-jit.md Q2 = C | FR-15 |
| OD-8 | JIT Q3: Cloud Mechanism | Both OIDC/SAML STS federation and Vault temporary IAM keys | frs-questions-jit.md Q3 = C | FR-16 |
| OD-9 | JIT Q4: Web App & API Mechanism | Both ephemeral RBAC/OIDC elevation and Envoy reverse-proxy sessions | frs-questions-jit.md Q4 = C | FR-17 |
| OD-10 | NHI Q1: NHI Types in Scope | Service Accounts, Workloads, and AI Agents as Must | frs-questions-nhi.md Q1 = B | FR-19, FR-20, FR-21 |
| OD-11 | NHI Q2: Workload Auth Standards | Both OAuth 2.0 client_credentials and SPIFFE/mTLS SVIDs | frs-questions-nhi.md Q2 = C | FR-19 |
| OD-12 | NHI Q3: AI Agent Delegation | RFC 8693 Token Exchange / OBO with least-privilege scopes and JIT human approval | frs-questions-nhi.md Q3 = B | FR-20 |
| OD-13 | NHI Q4: NHI Governance | Mandatory human owner, max TTL/rotation, no static long-lived secrets | frs-questions-nhi.md Q4 = A | FR-21 |

## Users and permissions
| Role | Can | Cannot |
|---|---|---|
| Tenant Admin | Manage users, roles, policies, OIDC clients, SCIM, vault items, JIT targets, and view audit logs within their tenant | Access other tenants' data or alter/delete audit logs |
| Approver | Approve or deny JIT privileged access requests within assigned scope | Self-approve own JIT requests |
| Standard User | Authenticate, manage own MFA/passkeys, request JIT access, launch approved SSH/DB/Cloud/Web sessions | View raw vault secrets directly or manage other users |
| Break-Glass Admin | Activate emergency break-glass access with mandatory justification and dual-control alert | Bypass audit logging |
| Workload / Service Account | Authenticate via SPIFFE SVID mTLS or OAuth 2.0 client_credentials within assigned scope | Persist without a human owner or exceed max TTL |
| AI Agent | Act via RFC 8693 OBO delegated token and request JIT human approval for high-risk actions | Self-approve JIT requests or escalate beyond delegated user scope |

## User flows
### UF-1 Login and MFA Authentication
- Entry: Unauthenticated user navigates to the React Portal via Envoy.
- Main: 1. User selects tenant and enters username/email and password (or Passkey). 2. System validates credentials against MySQL. 3. System challenges with TOTP or WebAuthn. 4. System creates an opaque session in Redis, sets an HTTP-only cookie, and logs the event.
- Alternative: User authenticates directly with a registered WebAuthn Passkey.
- Exception: Invalid credentials or failed MFA increments failure counter; after limit, account locks and user sees lockout message.

```mermaid
%% Title: Login and MFA Authentication
flowchart TD
  A[User opens Portal] --> B[Enter Tenant and Credentials]
  B --> C{Valid Credentials?}
  C -- No --> D[Increment Failure Counter]
  C -- Yes --> E[Challenge TOTP or WebAuthn]
  E --> F{MFA Valid?}
  F -- No --> D
  F -- Yes --> G[Create Redis Session and Audit Log]
```
Text alternative: User enters tenant and credentials, passes credential and MFA checks, and receives a Redis-backed session with an audit log entry.

### UF-2 OIDC Authorization Code Flow with PKCE
- Entry: Client application redirects user to `/oauth/authorize` via Envoy.
- Main: 1. System verifies client, redirect URI, and PKCE challenge. 2. User authenticates (UF-1) if no active session exists. 3. System issues authorization code. 4. Client exchanges code + verifier at `/oauth/token` for short-lived JWTs.
- Alternative: Client uses active Redis session for SSO without re-entering credentials.
- Exception: Invalid redirect URI or PKCE mismatch returns `invalid_request` error and logs the attempt.

```mermaid
%% Title: OIDC Authorization Code Flow
flowchart TD
  A[Client redirects to Authorize] --> B{Valid Client and PKCE?}
  B -- No --> C[Return invalid_request]
  B -- Yes --> D[Authenticate User via UF-1]
  D --> E[Issue Auth Code]
  E --> F[Exchange Code for JWTs]
```
Text alternative: Client redirects to the authorize endpoint, validates PKCE, authenticates the user, and exchanges the code for JWTs.

### UF-3 Multi-Target JIT Privileged Access Flow
- Entry: Authenticated user requests JIT access to a target (SSH host, Database, Cloud Provider, Web App, or Custom API).
- Main: 1. User submits JIT request with target, role/scope, duration, and justification. 2. Approver reviews and approves request. 3. System provisions target access: SSH proxy session, dynamic DB user/proxy, Cloud STS token or temp IAM key, or ephemeral OIDC/Envoy elevation. 4. System records all actions and auto-revokes access at lease expiry.
- Alternative: User invokes Break-Glass flow for emergency access, triggering immediate high-severity alerts.
- Exception: Request denied or expired; access is blocked, temporary credentials are revoked, and the event is logged.

```mermaid
%% Title: Multi-Target JIT Privileged Access
flowchart TD
  A[User submits JIT Request] --> B{Approved?}
  B -- No --> C[Deny and Log]
  B -- Yes --> D{Target Type}
  D -- SSH or DB --> E[Provision Dynamic Creds and Proxy]
  D -- Cloud --> F[Issue STS Token or Temp IAM Key]
  D -- Web or API --> G[Elevate OIDC/AuthZEN or Envoy Proxy]
  E --> H[Record and Auto-Revoke at Expiry]
  F --> H
  G --> H
```
Text alternative: User requests JIT access, receives approval, is provisioned target-specific ephemeral access, and is automatically revoked at lease expiry.

### UF-4 Non-Human Identity (Workload & AI Agent) Authentication and Delegation
- Entry: Workload or AI Agent initiates an API/tool call through Envoy.
- Main: 1. Workload authenticates via SPIFFE SVID mTLS or OAuth 2.0 `client_credentials` (or AI Agent exchanges a user token via RFC 8693 OBO). 2. PolicyService verifies NHI owner status, least-privilege scope, and tenant isolation. 3. For high-risk agent actions, PamProxyService pauses execution until a human Approver grants a JIT lease. 4. Action executes and AuditService logs both actor (`sub`) and delegator (`act`).
- Alternative: Workload fetches short-lived dynamic DB/Cloud credentials from VaultService using its SPIFFE/OIDC identity.
- Exception: Missing human owner, expired TTL, or unapproved high-risk agent call is denied with HTTP 403 and logged.

```mermaid
%% Title: NHI and AI Agent Delegation Flow
flowchart TD
  A[Workload or AI Agent calls Envoy] --> B{Valid SPIFFE or OAuth/OBO Token?}
  B -- No --> C[Deny 401 and Log]
  B -- Yes --> D{Active Owner and Policy Allow?}
  D -- No --> E[Deny 403 and Log]
  D -- Yes --> F{High-Risk Agent Action?}
  F -- No --> G[Execute and Audit sub + act]
  F -- Yes --> H[Require Human JIT Approval]
  H --> G
```
Text alternative: Workload or AI Agent authenticates via SPIFFE or OAuth/OBO, passes owner and policy checks, obtains human JIT approval if high-risk, and is audited.

## Experience states
| Step or screen | Empty | Loading | Offline | Error | Partial | Success |
|---|---|---|---|---|---|---|
| Login / MFA | Blank tenant and credential inputs | Spinner with disabled submit button | Banner: "Network unavailable; retry" | Inline error: "Invalid credentials or MFA" | Password accepted, awaiting MFA step | Redirect to Portal dashboard |
| 9-Dot App Switcher & Admin Modules | "No records found" with Create CTA | Skeleton table rows | Cached read-only banner; writes disabled | Toast with retry action | Some microservices degraded; banner shown | Updated table with confirmation toast |
| JIT & Session Launcher | "No active JIT leases" | "Provisioning ephemeral access..." | "Connection lost; reconnecting..." | "Lease expired or denied" | Lease active, recording/timer visible | Connected to SSH/DB/Cloud/Web target |

## Requirements
| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-1 | The system shall isolate all tenants, users, roles, policies, vault items, and audit logs using silo-based per-tenant MySQL databases, namespaced Redis keys, and per-tenant Vault KEKs keyed by `tenant_id`. | Must | OD-2, AS-7 |
| FR-2 | When a user registers or updates a password, the system shall hash it using Argon2id and enforce NIST SP 800-63-4 complexity/breach rules. | Must | UF-1 |
| FR-3 | The system shall support TOTP (RFC 6238) and WebAuthn/Passkeys (Level 3) for multi-factor authentication. | Must | OD-3 |
| FR-4 | When a user authenticates via the UI, the system shall create an opaque session in Redis with an HTTP-only, TLS-only, SameSite=Lax cookie. | Must | OD-4 |
| FR-5 | The system shall record every authentication, authorization, admin, vault, and PAM event in an append-only MySQL audit table with SHA-256 hash chaining. | Must | OD-5 |
| FR-6 | The system shall asynchronously ship audit log batches to an external WORM object storage sink. | Must | OD-5 |
| FR-7 | The system shall act as an OIDC/OAuth 2.0 provider using OpenIddict with PKCE (RFC 7636) and RFC 9700 compliance, issuing short-lived JWTs for API clients. | Must | AS-2, OD-4 |
| FR-8 | The system shall evaluate authorization requests via a centralized Policy Decision Point (RBAC/ABAC) before granting resource access. | Must | SM-2 |
| FR-9 | The system shall expose SCIM 2.0 (RFC 7643/7644) endpoints for automated user and group provisioning. | Should | Scope |
| FR-10 | The system shall support joiner-mover-leaver (JML) workflows and periodic access reviews to certify or revoke entitlements. | Should | Scope |
| FR-11 | The system shall store privileged credentials using envelope encryption (NIST SP 800-57) in VaultService. | Must | PM-2 |
| FR-12 | The system shall support automated and on-demand password/key rotation for vaulted target accounts. | Should | Scope |
| FR-13 | When a user requests privileged access, the system shall enforce a Just-in-Time (JIT) approval workflow with time-bound leases. | Must | OD-6, UF-3 |
| FR-14 | The system shall route all privileged SSH traffic through Envoy (L4 TCP / L7 WebSocket) to PamProxyService and record session I/O for audit playback. | Must | OD-6, UF-3 |
| FR-15 | When Database JIT is approved, the system shall provision ephemeral dynamic DB credentials via VaultService and route DB sessions through Envoy (L4 TCP) to PamProxyService with query recording. | Must | OD-6, OD-7 |
| FR-16 | When Cloud Provider JIT is approved, the system shall broker short-lived OIDC/SAML STS role assumptions and Vault-managed temporary IAM keys, revoking them at lease expiry. | Must | OD-6, OD-8 |
| FR-17 | When Web App or Custom API JIT is approved, the system shall grant ephemeral RBAC/OIDC role/scope elevation via PolicyService and enforce reverse-proxied sessions at Envoy. | Must | OD-6, OD-9 |
| FR-18 | Where emergency access is required, the system shall provide a break-glass workflow that logs all actions and alerts Tenant Admins. | Should | Scope |
| FR-19 | The system shall authenticate workloads and service accounts via both OAuth 2.0 `client_credentials` (OpenIddict) and SPIFFE/SPIRE SVID mTLS at Envoy. | Must | OD-10, OD-11, UF-4 |
| FR-20 | When an AI Agent acts on behalf of a user or autonomously, the system shall enforce OAuth 2.0 Token Exchange (RFC 8693) least-privilege scopes and require human JIT approval for high-risk actions. | Must | OD-10, OD-12, UF-4 |
| FR-21 | The system shall require every non-human identity to have an assigned human owner, mandatory max TTL/rotation, and ephemeral credentials instead of static long-lived secrets. | Must | OD-10, OD-13 |
| NFR-1 | The system shall complete password + MFA authentication within 300 ms at p95. | Should | SM-1 |
| NFR-2 | The system shall evaluate policy decisions within 25 ms at p95. | Should | SM-2 |
| NFR-3 | The system shall enforce OWASP ASVS 5.0 controls across all Envoy routes and .NET 10 services. | Must | PM-1 |
| NFR-4 | The system shall encrypt all data in transit (TLS 1.3) and at rest (AES-256-GCM for vault secrets). | Must | PM-2 |
| NFR-5 | The system shall pass TDD unit, integration, and end-to-end test suites covering 100% of acceptance criteria and edge cases before release. | Must | AS-9 |
| NFR-6 | The system shall pass SonarQube static analysis, VAPT scans, attack-path review, and red-team break tests with 0 critical or high findings before release. | Must | AS-9 |

## Decision tables
| Inputs | Result | Precedence |
|---|---|---|
| Tenant suspended or user disabled | Deny access, revoke Redis session and active JIT leases | 1 |
| Account locked due to failed MFA/password | Deny access until lockout expires or admin unlocks | 2 |
| Valid session/JWT + Policy ALLOW + (if PAM) active JIT lease | Allow access to target (SSH, DB, Cloud, Web, API) | 3 |
| Any other case | Deny access and log event | 4 |

Lifecycle:
Start triggers: User login (UF-1), OIDC token exchange (UF-2), or JIT approval (UF-3).
End triggers: Explicit logout, session/JWT TTL expiration, admin revocation, or JIT lease expiration (triggering credential/key revocation and proxy termination).
At the limit: When max concurrent sessions or max JIT duration is reached, the oldest session is revoked or the active proxy/lease is terminated.

## Edge cases
| ID | Class | Case | Handled by | Status |
|---|---|---|---|---|
| EC-1 | boundary | Empty or max-length username/password/tenant_id | FR-1, FR-2 | covered |
| EC-2 | duplicate | Duplicate user email or SCIM externalId within same tenant | FR-1, FR-9 | covered |
| EC-3 | concurrency | Concurrent JIT approvals or simultaneous password/DB credential rotations | FR-12, FR-13, FR-15 | covered |
| EC-4 | partial-failure | WORM sink unavailable while MySQL audit write succeeds, or cloud/DB revocation fails on lease expiry | FR-5, FR-6, FR-15, FR-16 | covered |
| EC-5 | time | Clock skew on TOTP (allow +/- 1 step) or expired JIT lease mid-session | FR-3, FR-13, FR-14, FR-17 | covered |
| EC-6 | permission | User attempts cross-tenant access or self-approves JIT request | FR-1, FR-8, FR-13 | covered |
| EC-7 | volume | Burst of login/audit events exceeding normal rate | NFR-1, Limits | covered |
| EC-8 | hostile-input | SQLi, XSS, or malformed JWT/PKCE payloads | FR-7, NFR-3 | covered |
| EC-9 | outage | Redis unavailable during login or session check | FR-4 | covered |
| EC-10 | migration | Schema/key rotation migration without downtime | FR-11 | covered |
| EC-11 | abuse | Brute-force password/TOTP guessing or credential stuffing | FR-2, FR-3 | covered |

## Error matrix
| Condition | System response | User sees | Recovery |
|---|---|---|---|
| Invalid credentials or MFA | Increment failure counter, log event | "Invalid credentials or MFA" | Retry or reset password |
| Rate limit exceeded | Return HTTP 429 from Envoy/Redis | "Too many attempts; wait before retrying" | Wait for cooldown |
| JIT lease expired | Terminate SSH/DB/Web proxy session, revoke dynamic creds/IAM keys | "Privileged lease expired" | Submit new JIT request |
| WORM sink unreachable | Queue batch for retry, alert ops | No user-facing error (logged) | Background worker retries |

## Data and integration
Reads and writes: Tenant, User, Credential/MFA, Role/Policy, Vault Secret (encrypted), JIT Request/Lease, SSH/DB Recording, and Audit Log in MySQL; Sessions and rate-limit counters in Redis; Audit archives in external WORM object storage; External integrations with Cloud Provider STS/IAM APIs and target Databases.
Retention: Audit logs retained for 365 days in MySQL and per compliance policy in WORM storage; SSH/DB recordings retained for 180 days; Redis sessions expire at TTL.
Readers: Tenant Admins (own tenant), Auditors (read-only audit/recordings), and backend services via Envoy.
Sensitive data: Password hashes, TOTP secrets, WebAuthn public keys, vaulted credentials, ephemeral DB/Cloud keys, and SSH/DB session recordings.

## Security and abuse cases
| ID | Abuse case | Traces to | Sandbox target |
|---|---|---|---|
| ABU-1 | Cross-tenant IDOR attempt on `/users` or `/vault` | FR-1, FR-8 | localhost (Envoy) |
| ABU-2 | Brute-force TOTP/password guessing bypassing rate limits | FR-2, FR-3 | localhost (IdentityService) |
| ABU-3 | Tampering with MySQL audit_log row | FR-5 | localhost (AuditService) |
| ABU-4 | Self-approval of JIT privileged access request or using expired Cloud/DB/Web lease | FR-13, FR-15, FR-16, FR-17 | localhost (PamProxyService) |
| ABU-5 | AI Agent confused-deputy privilege escalation or orphaned NHI without human owner | FR-19, FR-20, FR-21 | localhost (IdentityService) |

## Limits
| Name | Value |
|---|---|
| Max failed login attempts before lockout | 5 attempts in 15 minutes |
| Opaque UI session idle TTL | 30 minutes (max 8 hours) |
| Access JWT TTL | 5 minutes |
| Refresh token TTL | 24 hours |
| Max JIT privileged session duration | 4 hours |
| Max SSH/DB recording chunk size | 10 MB per upload part |
| Max NHI / AI Agent delegated token TTL | 15 minutes |

## Risks
| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-1 | Scope creep across 6 phases and 5 JIT targets delays Phase 1 MVP | Medium | High | Deliver phase-by-phase; lock Phase 1 behind FR-1..FR-6 |
| R-2 | Cryptographic or protocol flaw in auth/vault | Low | Critical | Use OpenIddict (FR-7) and NIST SP 800-57 envelope encryption (FR-11) |
| R-3 | Orphaned ephemeral DB/Cloud credentials on network failure | Medium | High | Background lease reaper with idempotent revocation retries (FR-15, FR-16) |

## Open questions
N/A: all owner questions in `frs-questions.md`, `frs-questions-jit.md`, and `frs-questions-nhi.md` are answered and recorded in `Owner decisions`.

## Acceptance criteria
| ID | Criterion | Traces to |
|---|---|---|
| AC-FR-1 | Given an authenticated user in Tenant A, when the user requests a Tenant B resource or self-approves a JIT request, then Envoy/Service returns HTTP 403 and logs the attempt. | FR-1, FR-8, EC-6, ABU-1 |
| AC-FR-2 | Given a user with Argon2id password and TOTP/WebAuthn, when the user submits valid credentials within 5 attempts and +/- 1 TOTP step, then IdentityService creates a Redis session, sets an HTTP-only cookie, and returns 200; if Redis is down, login fails closed with 503. | FR-2, FR-3, FR-4, EC-1, EC-5, EC-9, EC-11, ABU-2 |
| AC-FR-3 | Given an append-only MySQL audit table and WORM sink, when events arrive or a MySQL row is altered, then SHA-256 hash-chain verification detects tampering and WORM sync retries on sink outage. | FR-5, FR-6, EC-4, EC-7, ABU-3 |
| AC-FR-4 | Given a registered OIDC client with PKCE, when the client completes the auth code flow with valid inputs, then OpenIddict issues a 5-minute JWT; malformed payloads return 400. | FR-7, NFR-3, EC-8 |
| AC-FR-5 | Given a vaulted credential, when stored or rotated, then VaultService encrypts it with AES-256-GCM envelope encryption and supports zero-downtime key rotation. | FR-11, NFR-4, EC-10 |
| AC-FR-6 | Given an approved SSH or Database JIT lease, when the user connects via PamProxyService, then dynamic DB credentials are provisioned, the SSH/DB session is recorded, concurrent approvals are serialized, and access is revoked at lease expiry. | FR-13, FR-14, FR-15, EC-2, EC-3, ABU-4 |
| AC-FR-7 | Given an approved Cloud or Web/API JIT lease, when the user accesses the target, then STS/temp IAM keys or OIDC/Envoy elevations are issued and automatically revoked at lease expiry. | FR-16, FR-17, EC-4, EC-5, ABU-4 |
| AC-FR-8 | Given a workload or AI Agent, when it authenticates via SPIFFE/client_credentials or RFC 8693 OBO without an active human owner or without JIT approval for a high-risk call, then Envoy/PolicyService denies with 403 and logs `sub` + `act`. | FR-19, FR-20, FR-21, ABU-5 |
| AC-NFR-1 | Given the full codebase and running localhost stack, when TDD unit/E2E suites, SonarQube, VAPT, and red-team break tests (`ABU-1`..`ABU-5`) execute, then all tests pass with 0 critical or high findings. | NFR-5, NFR-6 |

## Self-check
| No | Question | Answer | Evidence |
|---|---|---|---|
| 1 | Problem, root cause, and metrics stated | yes | Problem section, SM-1..SM-4 |
| 2 | Problem challenged with steelman and pre-mortem | yes | Challenge section, PM-1..PM-4 |
| 3 | At least 3 options compared including do nothing | yes | Options section, OPT-A..OPT-C |
| 4 | Form (full or spike) declared and within FR cap | yes | Form: full, 21 FRs (<= 40) |
| 5 | Scope In and Won't list present | yes | Scope section |
| 6 | Owner decisions mapped to requirements | yes | Owner decisions OD-1..OD-13 |
| 7 | User flows have Main, Alternative, Exception, Mermaid, Text alternative | yes | UF-1..UF-4 |
| 8 | Experience states have no empty cells | yes | Experience states table |
| 9 | Every Must requirement has an acceptance criterion | yes | Acceptance criteria AC-FR-1..AC-FR-8 |
| 10 | Decision tables and lifecycle present | yes | Decision tables section |
| 11 | All 11 edge-case classes covered | yes | Edge cases EC-1..EC-11 |
| 12 | Data retention, readers, and sensitive data stated | yes | Data and integration section |
| 13 | Security and abuse cases traced | yes | Security and abuse cases ABU-1..ABU-5 |
| 14 | No open questions remain | yes | Open questions: N/A |

## Handoff
Scope lock candidates: FR-1, FR-2, FR-3, FR-4, FR-5, FR-6, FR-7, FR-8, FR-11, FR-13, FR-14, FR-15, FR-16, FR-17, FR-19, FR-20, FR-21, NFR-3, NFR-4, NFR-5, NFR-6
Won't list for the scope lock: Custom-written OAuth/OIDC cryptography, RDP/VNC desktop protocol proxies, mobile native apps
Test specs: AC-FR-1, AC-FR-2, AC-FR-3, AC-FR-4, AC-FR-5, AC-FR-6, AC-FR-7, AC-FR-8, AC-NFR-1
Break test inputs: ABU-1, ABU-2, ABU-3, ABU-4, ABU-5
First unit of work: Phase 1 — IdentityService + AuditService + Envoy + React Auth UI (FR-1..FR-6)
