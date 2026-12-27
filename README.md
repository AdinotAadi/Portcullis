# Portcullis

Portcullis is an open-source, multi-tenant **Identity and Access Management (IAM)** and **Privileged Access Management (PAM)** platform. It is built as a standards-based learning and reference monorepo using **.NET 10 LTS**, **MySQL**, **Redis**, **Envoy**, and **React**.

## Core Model: Four Pillars

Portcullis is organized around the four pillars of IAM, with PAM applying all four to high-risk and privileged accounts:

1. **Authentication** — Verifying human and non-human identities (Argon2id passwords, TOTP, WebAuthn/Passkeys, OIDC/OAuth 2.0, SPIFFE/SPIRE SVIDs, and RFC 8693 AI Agent delegation).
2. **Authorization** — Evaluating access decisions via RBAC/ABAC policies (AuthZEN-style Policy Decision Point) and time-bound Just-in-Time (JIT) leases.
3. **Administration** — Managing multi-tenant identity lifecycles, SCIM 2.0 provisioning, joiner-mover-leaver (JML) workflows, access reviews, and credential rotation.
4. **Audit** — Recording every authentication, policy, vault, and privileged session event in a tamper-evident, hash-chained audit trail with WORM export and session playback.

---

## Architecture and Stack

All external traffic enters through **Envoy** as the single API gateway, routing requests to **five .NET 10 LTS microservices** and the **React + TypeScript** frontends. Services are split by security responsibility (bounded context) so sensitive primitives—such as vault encryption keys and audit log writes—remain strictly isolated.

```mermaid
flowchart TB
  User["User / Admin Browser"] --> Envoy["Envoy API & TCP Gateway"]
  Client["OIDC / API / SCIM Clients"] --> Envoy
  SSH["Privileged SSH / DB Clients"] -->|L4 TCP Proxy| Envoy

  Envoy --> React["Unified React SPA (9-Dot App Switcher)"]
  Envoy --> Identity["IdentityService (.NET 10)"]
  Envoy --> Policy["PolicyService (.NET 10)"]
  Envoy --> Vault["VaultService (.NET 10)"]
  Envoy --> PamProxy["PamProxyService (.NET 10)"]
  Envoy --> Audit["AuditService (.NET 10)"]

  Identity --> Redis[("Redis (Sessions & Rate Limits)")]
  Identity --> MySQL[("MySQL")]
  Policy --> MySQL
  Vault --> MySQL
  PamProxy --> Vault
  PamProxy --> MySQL
  Audit --> MySQL
  Audit --> WORM[("External WORM Storage")]
```

### Backend Microservices (.NET 10 LTS / C#)

| Service | Responsibility | Security Boundary |
|---|---|---|
| **`IdentityService`** | Multi-tenant users/realms, Argon2id password hashing, TOTP (RFC 6238), WebAuthn/Passkeys, opaque Redis UI sessions, OIDC/OAuth 2.0 provider (OpenIddict + PKCE), SPIFFE/mTLS workload auth, and RFC 8693 AI Agent Token Exchange | Owns credential verifiers, MFA secrets, NHI ownership metadata, and signing keys |
| **`PolicyService`** | Centralized RBAC/ABAC Policy Decision Point (AuthZEN-style), SCIM 2.0 provisioning endpoints, JML workflows, and periodic access reviews | Evaluates all entitlement and tenant-isolation checks |
| **`VaultService`** | Privileged credential storage using AES-256-GCM envelope encryption (NIST SP 800-57) and automated/on-demand password & key rotation | Only service permitted to access master/data encryption keys |
| **`PamProxyService`** | Just-in-Time (JIT) access approvals, break-glass emergency access, SSH/DB session proxies with recording, and Cloud STS / Web proxy brokering | Enforces time-bound leases, revokes ephemeral credentials, and records all privileged sessions |
| **`AuditService`** | Append-only MySQL audit log with SHA-256 hash chaining and asynchronous batch shipping to external WORM object storage | Append-only; detects any tampering or row modification |

### Infrastructure and Frontends

- **API & TCP Gateway**: Envoy (single ingress for all traffic: L7 HTTP/WebSocket routing, gateway-level API versioning/path rewriting so internal `.NET 10` services stay unversioned, L4 TCP proxy for SSH/DB clients, TLS termination, and rate-limiting)
- **Database**: MySQL (silo-based tenant isolation with per-tenant databases/schemas per service, a control-plane Tenant Registry, and EF Core migrations run across tenant silos via a dedicated pre-deploy migrator using Expand-and-Contract)
- **Cache & Sessions**: Redis (opaque HTTP-only UI session store, login/API rate-limit counters)
- **Frontends**: Single unified React + TypeScript SPA hosted behind Envoy, featuring a permission-driven **9-dot App Switcher** (`My Access`, `JIT Access & Sessions`, `Approvals`, `Credential Vault`, `Identity & Policies`, `Audit & Recordings`) with `React.lazy` route-based code splitting

---

## Roadmap (6 Phases)

1. **Phase 1 — Foundation**: Multi-tenant users, Argon2id password + TOTP/WebAuthn login, opaque Redis sessions, Envoy routing, and SHA-256 hash-chained audit log.
2. **Phase 2 — Federation & Authorization**: OIDC/OAuth 2.0 provider (OpenIddict with PKCE and RFC 9700 compliance) and RBAC/ABAC Policy Decision Point.
3. **Phase 3 — Lifecycle & Governance**: SCIM 2.0 provisioning, joiner-mover-leaver (JML) workflows, and periodic access reviews.
4. **Phase 4 — PAM Vault**: Envelope-encrypted credential vault (NIST SP 800-57) and automated password/key rotation.
5. **Phase 5 — Multi-Target JIT & Session Proxies**: Just-in-Time access approvals with automatic lease revocation across:
   - **SSH Hosts**: Proxied SSH sessions with I/O recording
   - **Databases (MySQL/PostgreSQL)**: Vault-generated ephemeral dynamic credentials + DB protocol proxy with query recording
   - **Cloud Providers (AWS/GCP/Azure)**: Short-lived OIDC/SAML STS role assumption + Vault-managed temporary IAM keys
   - **Web Applications & Custom APIs**: Ephemeral RBAC/OIDC role/scope elevation (`PolicyService` AuthZEN) + Envoy reverse-proxied sessions
6. **Phase 6 — Hardening & Scale**: Break-glass emergency access, WORM audit sink integration, high availability, load testing, and OWASP ASVS 5.0 threat model review.

---

## Standards and References

- **Fundamentals & Architecture**: IDPro Body of Knowledge, NIST SP 800-207 (Zero Trust), NIST SP 800-162 (ABAC), NIST SP 1800-18 (PAM)
- **Identity & Authentication**: NIST SP 800-63-4 (63A/63B/63C), W3C WebAuthn Level 3, TOTP (RFC 6238)
- **Federation & Tokens**: OAuth 2.0 (RFC 6749), PKCE (RFC 7636), OAuth Security BCP (RFC 9700), OpenID Connect Core, JWT (RFC 7519 / RFC 8725)
- **Lifecycle & Authorization**: SCIM 2.0 (RFC 7643 / RFC 7644), AuthZEN Authorization API 1.0
- **Non-Human Identities & Workloads**: SPIFFE/SPIRE, OAuth 2.0 Token Exchange (RFC 8693), OWASP Non-Human Identities Top 10
- **Security & Key Management**: OWASP ASVS 5.0, NIST SP 800-57 (Key Management), NIST SP 800-53 Rev. 5 (AC, IA, AU)

---

## Engineering, Testing, and Security Gates

- **Test-Driven Development (TDD)**: Red-Green-Refactor unit tests, integration tests, and full end-to-end (E2E) QA suites covering all user flows, edge cases, and tenant-isolation boundaries.
- **Static Analysis & Quality**: SonarQube quality gates with zero critical/high vulnerabilities or code smells.
- **VAPT & Red-Team Break Testing**: Automated Vulnerability Assessment and Penetration Testing (VAPT), attack-path reviews, and active red-team break-test events against every abuse case (`ABU-1`–`ABU-5`).

---

## Local Configuration

With MySQL configured, VaultService needs `PORTCULLIS_VAULT_MASTER_KEY`, a base64 value of 32 random bytes. It wraps the tenant keys. Add it to your `.env` file one time:

```bash
echo "PORTCULLIS_VAULT_MASTER_KEY=$(openssl rand -base64 32)" >> .env
```

Keep this value. If you lose it or change it, VaultService cannot decrypt the stored secrets. Run the Migrator again to create the `tenant_keks` table.

PamProxyService calls VaultService at `PORTCULLIS_VAULT_URL` (default `http://127.0.0.1:5003`).

PamProxyService uses EF Core migrations. If your tenant PAM database is older than the migrations, the Migrator fails on it. Back up its records, drop that database and run the Migrator again.

## Documentation

- [Functional Requirements Specification (FRS)](aidlc-docs/inception/requirements/frs.md)
- [FRS Clarification Answers](aidlc-docs/inception/requirements/frs-questions.md)
- [FRS JIT Clarification Answers](aidlc-docs/inception/requirements/frs-questions-jit.md)
- [FRS NHI & AI Agent Clarification Answers](aidlc-docs/inception/requirements/frs-questions-nhi.md)
