import { lazy } from 'react';
import type { AppModuleDefinition, AppModuleId } from '../types/modules';

export const APP_MODULES: readonly AppModuleDefinition[] = [
  { id: 'my-access', label: 'My Access', description: 'Profile, TOTP, Passkeys, and active sessions' },
  { id: 'jit', label: 'JIT & Sessions', description: 'Request SSH, DB, Cloud, and Web JIT access' },
  { id: 'approvals', label: 'Approvals', description: 'Review and approve JIT privileged requests' },
  { id: 'vault', label: 'Credential Vault', description: 'Envelope-encrypted secrets and rotation' },
  { id: 'admin', label: 'Identity & Policies', description: 'Users, OIDC clients, RBAC, and SCIM' },
  { id: 'audit', label: 'Audit & Recordings', description: 'Hash-chained logs and session playback' },
];

export const LAZY_MODULES: Record<AppModuleId, React.LazyExoticComponent<React.ComponentType>> = {
  'my-access': lazy(() => import('./MyAccessModule')),
  jit: lazy(() => import('./JitModule')),
  approvals: lazy(() => import('./ApprovalsModule')),
  vault: lazy(() => import('./VaultModule')),
  admin: lazy(() => import('./AdminModule')),
  audit: lazy(() => import('./AuditModule')),
};
