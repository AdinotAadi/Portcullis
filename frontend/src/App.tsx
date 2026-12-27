import { Suspense, useState } from 'react';
import { AppSwitcher9Dot } from './components/AppSwitcher9Dot';
import { AuthLoginPanel } from './components/AuthLoginPanel';
import { ExperienceStateBanner } from './components/ExperienceStateBanner';
import { LAZY_MODULES } from './modules/registry';
import { getTenantSlugFromHost } from './services/tenantHost';
import type { AppModuleId, ExperienceStatus } from './types/modules';

interface AppProps {
  initialAuthenticated?: boolean;
  initialModules?: readonly AppModuleId[];
  initialStatus?: ExperienceStatus;
  hostname?: string;
}

export function App({
  initialAuthenticated = false,
  initialModules = ['my-access', 'jit'],
  initialStatus = 'success',
  hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost',
}: AppProps) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [activeModule, setActiveModule] = useState<AppModuleId>(initialModules[0] ?? 'my-access');
  const [status, setStatus] = useState<ExperienceStatus>(initialStatus);
  const tenantSlug = getTenantSlugFromHost(hostname);

  const ActiveComponent = LAZY_MODULES[activeModule];

  if (!authenticated) {
    return (
      <main>
        <ExperienceStateBanner status={status} onRetry={() => setStatus('success')} />
        <AuthLoginPanel
          tenantSlug={tenantSlug}
          onPasswordSubmit={async () => 'mfa_required'}
          onTotpSubmit={async () => setAuthenticated(true)}
          onPasskeyLogin={async () => setAuthenticated(true)}
        />
      </main>
    );
  }

  return (
    <div>
      <header className="pc-shell-header">
        <span className="pc-brand">Portcullis ({tenantSlug})</span>
        <AppSwitcher9Dot
          allowedModules={initialModules}
          activeModule={activeModule}
          onSelectModule={setActiveModule}
        />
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
  );
}

export default App;
