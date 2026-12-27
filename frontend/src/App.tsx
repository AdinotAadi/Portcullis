import { Suspense, useState } from 'react';
import { AppSwitcher9Dot } from './components/AppSwitcher9Dot';
import { AuthLoginPanel } from './components/AuthLoginPanel';
import { ExperienceStateBanner } from './components/ExperienceStateBanner';
import { SessionContext, type ActiveSession } from './context/SessionContext';
import { LAZY_MODULES } from './modules/registry';
import { portcullisApi } from './services/api';
import { getTenantSlugFromHost } from './services/tenantHost';
import type { AppModuleId, ExperienceStatus } from './types/modules';

interface AppProps {
  initialAuthenticated?: boolean;
  initialModules?: readonly AppModuleId[];
  initialStatus?: ExperienceStatus;
  hostname?: string;
}

const DEFAULT_MODULES: readonly AppModuleId[] = [
  'my-access',
  'jit',
  'approvals',
  'vault',
  'admin',
  'audit'
];

export function App({
  initialAuthenticated = false,
  initialModules = DEFAULT_MODULES,
  initialStatus = 'success',
  hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost'
}: AppProps) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [activeModule, setActiveModule] = useState<AppModuleId>(initialModules[0] ?? 'my-access');
  const [status, setStatus] = useState<ExperienceStatus>(initialStatus);
  const tenantSlug = getTenantSlugFromHost(hostname);
  const apiTenantSlug = tenantSlug === 'default' ? 'demo' : tenantSlug;

  const [pendingAuth, setPendingAuth] = useState<{
    sessionId: string;
    tenantId: string;
    userId: string;
    email: string;
  } | null>(null);

  const [session, setSession] = useState<ActiveSession>({
    tenantId: '00000000-0000-0000-0000-000000000000',
    userId: '00000000-0000-0000-0000-000000000000',
    email: 'admin@demo.portcullis.local',
    tenantSlug: apiTenantSlug
  });

  const ActiveComponent = LAZY_MODULES[activeModule];

  if (!authenticated) {
    return (
      <main>
        <ExperienceStateBanner status={status} onRetry={() => setStatus('success')} />
        <AuthLoginPanel
          tenantSlug={tenantSlug}
          onPasswordSubmit={async (email, password) => {
            const res = await portcullisApi.login(email, password, apiTenantSlug);
            setPendingAuth({
              sessionId: res.sessionId,
              tenantId: res.tenantId,
              userId: res.userId,
              email
            });
            return res.mfaRequired ? 'mfa_required' : 'authenticated';
          }}
          onTotpSubmit={async (code) => {
            if (!pendingAuth) {
              throw new Error('No active login session. Please sign in again.');
            }
            await portcullisApi.verifyMfa(
              pendingAuth.tenantId,
              pendingAuth.sessionId,
              pendingAuth.userId,
              code
            );
            setSession({
              tenantId: pendingAuth.tenantId,
              userId: pendingAuth.userId,
              email: pendingAuth.email,
              tenantSlug: apiTenantSlug
            });
            setAuthenticated(true);
          }}
          onPasskeyLogin={async () => {
            setAuthenticated(true);
          }}
        />
      </main>
    );
  }

  return (
    <SessionContext.Provider value={session}>
      <div>
        <header className="pc-shell-header">
          <span className="pc-brand">Portcullis ({tenantSlug})</span>
          <div className="pc-inline-actions" style={{ alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: '#c6c6c6' }}>{session.email}</span>
            <AppSwitcher9Dot
              allowedModules={initialModules}
              activeModule={activeModule}
              onSelectModule={setActiveModule}
            />
            <button
              type="button"
              className="pc-btn-secondary pc-btn-sm"
              style={{ color: '#ffffff', borderColor: '#525252' }}
              onClick={() => {
                setAuthenticated(false);
                setPendingAuth(null);
              }}
            >
              Sign out
            </button>
          </div>
        </header>
        <main className="pc-main">
          <ExperienceStateBanner status={status} onRetry={() => setStatus('success')} />
          <div className="pc-card">
            <Suspense fallback={<div role="status" className="pc-banner">Loading module...</div>}>
              <ActiveComponent />
            </Suspense>
          </div>
        </main>
      </div>
    </SessionContext.Provider>
  );
}

export default App;
