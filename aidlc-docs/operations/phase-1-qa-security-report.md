# Phase 1 QA, Red-Team Break Tests, and Security Report

Status: passed
Scope: Phase 1 Foundation (Stories #8, #9, #10, #11, #12)

## 1. Test and Break-Test Results

- `.NET 10` Build (`backend/Portcullis.slnx`): 0 warnings, 0 errors.
- `Portcullis.ControlPlane.Tests`: 17 passed, 0 failed.
- `Portcullis.IdentityService.Tests`: 17 passed, 0 failed.
- `Portcullis.AuditService.Tests`: 4 passed, 0 failed.
- `Portcullis.Phase1.BreakTests`: 4 passed, 0 failed (`ABU-1` cross-tenant IDOR, `ABU-2` brute-force lockout + TOTP replay, `ABU-3` audit log tampering).
- `frontend/` (`tsc --noEmit`, `vitest run`, `vite build`): 4 passed, 0 failed, 6 lazy module chunks built.

## 2. Static Analysis, Dependency Audit, and VAPT Summary

- `npm audit --omit=dev` in `frontend/`: 0 vulnerabilities.
- Static pattern scan (`backend/src`, `frontend/src`): 0 hits for `eval()`, raw SQL (`FromSqlRaw`/`ExecuteSqlRaw`), hardcoded passwords, or `localStorage`/`sessionStorage` token storage.
- `scripts/aidlc_sonar_scan.py --src . --project-key portcullis --dry-run`: verified SonarQube scan plan (`sonarqube:community` + `sonar-scanner-cli:latest`). Full container scan requires Docker daemon with `sonarqube:community`.

## 3. Phase 1 Attack-Path Review

| Surface | Control Verified | Evidence |
|---|---|---|
| Envoy Edge (`infra/envoy/envoy.yaml`) | Strips untrusted `x-tenant-id` header; preserves `Host` for subdomain parsing | `request_headers_to_remove` |
| Tenant Silos (`Portcullis.ControlPlane`) | Strict slug regex; UUID hex database names; fails closed on suspended or mismatched tenant | `TenantSiloRegistryTests`, `ABU-1` |
| AuthN & MFA (`Portcullis.IdentityService`) | Argon2id PHC hashing, NIST SP 800-63-4 length/blocklist, 5-attempt lockout, `HttpOnly` Redis sessions, TOTP replay guard, WebAuthn `SignCount` clone check | `IdentityService.Tests`, `ABU-2` |
| Audit Log (`Portcullis.AuditService`) | SHA-256 hash chain with unique `SequenceNumber` and tamper verification | `AuditService.Tests`, `ABU-3` |
| Unified React SPA (`frontend/`) | `credentials: 'include'`, zero `localStorage` tokens, `React.lazy` module isolation | `App.test.tsx` |
