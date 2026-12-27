export interface LoginResponse {
  sessionId: string;
  tenantId: string;
  userId: string;
  mfaRequired: boolean;
}

export interface VaultSecretMetadata {
  secretId: string;
  name: string;
  targetType: number | string;
  keyVersion: number;
  secretVersion: number;
  nextRotationAtUtc: string | null;
  updatedAtUtc: string;
}

export interface JitRequestItem {
  id: string;
  requesterId: string;
  targetType: number | string;
  targetResource: string;
  vaultSecretId: string;
  justification: string;
  status: number | string;
  requestedDurationMinutes: number;
  isBreakGlass: boolean;
  approverId: string | null;
  expiresAtUtc: string | null;
  createdAtUtc: string;
}

export interface PamSessionItem {
  sessionId: string;
  jitRequestId: string;
  userId: string;
  targetType: number | string;
  targetResource: string;
  startedAtUtc: string;
  endedAtUtc: string | null;
  terminationReason: string | null;
  recordingHashSha256: string | null;
}

export interface WorkloadItem {
  id: string;
  name: string;
  kind: number | string;
  spiffeId: string;
  credentialType: number | string;
  scopeCeiling: string[];
  isActive: boolean;
  createdAtUtc: string;
}

export interface AuditLogItem {
  id: string;
  sequenceNumber: number;
  occurredAtUtc: string;
  actorId: string;
  eventType: string;
  targetResource: string;
  outcome: number | string;
  entryHash: string;
}

export interface WormVerifyResult {
  isValid: boolean;
  failureReason: string | null;
  replicatedSequence: number;
  localMaxSequence: number;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; detail?: string };
      msg = body.error ?? body.detail ?? msg;
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const portcullisApi = {
  login: (email: string, password: string, tenantSlug: string) =>
    apiJson<LoginResponse>('/api/identity/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, tenantSlug })
    }),
  verifyMfa: (tenantId: string, sessionId: string, userId: string, code: string) =>
    apiJson<{ verified: boolean }>('/api/identity/mfa/verify', {
      method: 'POST',
      body: JSON.stringify({ tenantId, sessionId, userId, code })
    }),
  listSecrets: (tenantId: string) =>
    apiJson<VaultSecretMetadata[]>(`/api/vault/${tenantId}/secrets`),
  storeSecret: (tenantId: string, name: string, targetType: number, plaintextSecret: string) =>
    apiJson<VaultSecretMetadata>(`/api/vault/${tenantId}/secrets`, {
      method: 'POST',
      body: JSON.stringify({ name, targetType, plaintextSecret })
    }),
  rotateSecret: (tenantId: string, secretId: string) =>
    apiJson<VaultSecretMetadata>(`/api/vault/${tenantId}/secrets/${secretId}/rotate`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  rotateKek: (tenantId: string) =>
    apiJson<{ newKeyVersion: number; rewrappedSecretCount: number }>(`/api/vault/${tenantId}/kek/rotate`, {
      method: 'POST'
    }),
  listJitRequests: () => apiJson<JitRequestItem[]>('/api/pam/jit/requests'),
  submitJitRequest: (payload: {
    requesterId: string;
    targetType: number;
    targetResource: string;
    vaultSecretId: string;
    justification: string;
    requestedDurationMinutes: number;
  }) =>
    apiJson<JitRequestItem>('/api/pam/jit/requests', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  approveJit: (requestId: string, approverId: string) =>
    apiJson<JitRequestItem>(`/api/pam/jit/requests/${requestId}/approve?approverId=${approverId}`, {
      method: 'POST'
    }),
  denyJit: (requestId: string, approverId: string) =>
    apiJson<JitRequestItem>(`/api/pam/jit/requests/${requestId}/deny?approverId=${approverId}`, {
      method: 'POST'
    }),
  invokeBreakGlass: (payload: {
    responderId: string;
    targetType: number;
    targetResource: string;
    vaultSecretId: string;
    incidentJustification: string;
    durationMinutes: number;
  }) =>
    apiJson<JitRequestItem>('/api/pam/jit/break-glass', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listSessions: () => apiJson<PamSessionItem[]>('/api/pam/sessions'),
  openSession: (tenantId: string, jitRequestId: string, userId: string) =>
    apiJson<PamSessionItem>('/api/pam/sessions', {
      method: 'POST',
      body: JSON.stringify({ tenantId, jitRequestId, userId })
    }),
  closeSession: (sessionId: string) =>
    apiJson<PamSessionItem>(`/api/pam/sessions/${sessionId}/close`, { method: 'POST' }),
  listWorkloads: () => apiJson<WorkloadItem[]>('/api/identity/workloads'),
  registerWorkload: (payload: {
    tenantSlug: string;
    name: string;
    kind: number;
    credentialType: number;
    scopeCeiling: string[];
  }) =>
    apiJson<WorkloadItem>('/api/identity/workloads', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listAuditLogs: () => apiJson<AuditLogItem[]>('/api/audit/logs'),
  verifyAuditWorm: () => apiJson<WormVerifyResult>('/api/audit/verify')
};
