# FRS Clarification Questions: Non-Human Identities (NHI), Workloads & AI Agents

Please fill in your choice after each `[Answer]:` tag.

### Question 1: NHI Types in Scope

Which non-human identities should be **Must** in the FRS?

- **A)** Service Accounts / M2M APIs and CI/CD pipelines only
- **B)** Service Accounts, Workloads (containers/services), and AI Agents
- **C)** Other (please specify)

[Answer]: B

### Question 2: Workload & Service Authentication Standards

How should workloads and services authenticate to Portcullis and Envoy?

- **A)** OAuth 2.0 `client_credentials` (OpenIddict) with short-lived JWTs
- **B)** SPIFFE / SPIRE workload identity (X.509 / JWT SVIDs) + mTLS
- **C)** Both OAuth 2.0 `client_credentials` (OpenIddict) and SPIFFE/mTLS workload identity
- **D)** Other (please specify)

[Answer]: C

### Question 3: AI Agent Identity & Delegation Model

How should AI Agents be authorized when acting autonomously or on behalf of a user?

- **A)** Dedicated Agent identity with static RBAC roles only
- **B)** OAuth 2.0 Token Exchange (RFC 8693) / On-Behalf-Of (OBO) with **least-privilege scoped tokens** and **JIT human approval** for high-risk/privileged tool calls
- **C)** Other (please specify)

[Answer]: B

### Question 4: NHI Governance & Secretless Lifecycle (OWASP NHI Top 10)

How should Portcullis govern NHI credentials and ownership?

- **A)** Every NHI must have an assigned **human owner**, mandatory **max TTL / rotation**, and **no static long-lived secrets** where ephemeral tokens/mTLS are supported
- **B)** Standard API keys with optional rotation
- **C)** Other (please specify)

[Answer]: A
