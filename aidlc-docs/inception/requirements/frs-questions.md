# FRS Clarification Questions: Portcullis Phase 1

Please fill in your choice after each `[Answer]:` tag.

### Question 1: FRS Form and Scope

What should this FRS cover?

- **A)** Phase 1 only (Users, password + MFA login, sessions, tamper-evident audit log) as a **spike** (at most 12 Must / 20 FR)
- **B)** Phase 1 only as a **full** FRS (up to 40 FR)
- **C)** All 6 phases of the IAM/PAM platform as a **full** FRS
- **D)** Other (please specify)

[Answer]: C

### Question 2: Tenancy Model

How should tenancy work in Phase 1?

- **A)** Single-tenant (one organization/realm)
- **B)** Multi-tenant (organizations/realms from day one)
- **C)** Other (please specify)

[Answer]: B

### Question 3: Authentication Methods

Which authentication methods are Must-have in Phase 1?

- **A)** Password + TOTP (RFC 6238)
- **B)** Password + TOTP + WebAuthn/Passkeys
- **C)** Passwordless (WebAuthn/Passkeys) + TOTP fallback
- **D)** Other (please specify)

[Answer]: B

### Question 4: Session and Token Model

How should Phase 1 handle user sessions?

- **A)** Opaque server-side sessions stored in Redis (HTTP-only cookies for UI)
- **B)** JWT access/refresh tokens
- **C)** Both opaque Redis sessions for UI and JWTs for API clients
- **D)** Other (please specify)

[Answer]: C

### Question 5: Audit Log Tamper-Evidence and Retention

How should Phase 1 implement the tamper-evident audit log?

- **A)** Append-only MySQL table with SHA-256 hash chaining, 90-day retention
- **B)** Append-only MySQL table with SHA-256 hash chaining, 365-day retention
- **C)** External WORM/object storage sink in addition to MySQL
- **D)** Other (please specify)

[Answer]: C
