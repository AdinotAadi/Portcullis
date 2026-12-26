# FRS Clarification Questions: Expanded JIT Access

Please fill in your choice after each `[Answer]:` tag.

### Question 1: JIT Target Priority

Which JIT targets should be **Must** vs **Should** in the rebuilt FRS?

- **A)** SSH, Database, and Web Apps/Custom APIs as **Must**; Cloud Providers as **Should**
- **B)** SSH and Web Apps/Custom APIs as **Must**; Database and Cloud Providers as **Should**
- **C)** All five (SSH, Database, Cloud Providers, Web Apps, Custom APIs) as **Must**
- **D)** Other (please specify)

[Answer]: C

### Question 2: Database JIT Mechanism

How should Portcullis grant JIT access to Databases (e.g., MySQL, PostgreSQL)?

- **A)** Vault-generated **ephemeral dynamic DB credentials** (auto-created and revoked on lease expiry)
- **B)** **Database protocol proxy** with query/session recording (like JumpServer)
- **C)** Both dynamic credentials and protocol proxy recording
- **D)** Other (please specify)

[Answer]: C

### Question 3: Cloud Provider JIT Mechanism

How should Portcullis grant JIT access to Cloud Providers (AWS, GCP, Azure)?

- **A)** **OIDC/SAML Federation** (short-lived STS/workload role assumption using Portcullis as IdP)
- **B)** **Vault-managed temporary IAM access keys** (created and revoked on lease expiry)
- **C)** Both federation and temporary IAM keys
- **D)** Other (please specify)

[Answer]: C

### Question 4: Web Applications and Custom Client APIs JIT Mechanism

How should Portcullis enforce JIT access for internal/custom Web Apps and APIs?

- **A)** **Ephemeral RBAC/OIDC role & scope elevation** evaluated by `PolicyService` (AuthZEN) and enforced at `Envoy`
- **B)** **Reverse-proxied web sessions** with injected credentials (for legacy apps without OIDC)
- **C)** Both OIDC/AuthZEN role elevation and Envoy reverse-proxy session enforcement
- **D)** Other (please specify)

[Answer]: C
