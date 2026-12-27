import { useEffect, useState } from 'react';
import { useActiveSession } from '../context/SessionContext';
import { portcullisApi, type JitRequestItem, type PamSessionItem } from '../services/api';

export function MyAccessModule() {
  const session = useActiveSession();
  const [grants, setGrants] = useState<JitRequestItem[]>([]);
  const [pamSessions, setPamSessions] = useState<PamSessionItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([portcullisApi.listJitRequests(), portcullisApi.listSessions()])
      .then(([g, s]) => {
        if (!active) return;
        setGrants(g.filter((x) => String(x.status) === '2' || String(x.status) === 'Approved'));
        setPamSessions(s.filter((x) => !x.endedAtUtc));
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load access summary');
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section aria-labelledby="my-access-heading">
      <div className="pc-page-header">
        <div>
          <h1 id="my-access-heading">My Access</h1>
          <p className="pc-page-subtitle">
            Zero Standing Privileges overview for your active tenant session.
          </p>
        </div>
        <span className="pc-tag pc-tag-info">Tenant: {session.tenantSlug}</span>
      </div>

      {error && (
        <div role="status" className="pc-banner">
          {error}
        </div>
      )}

      <div className="pc-grid-3">
        <div className="pc-tile">
          <div className="pc-tile-label">Signed-In Principal</div>
          <div className="pc-tile-value" style={{ fontSize: '16px' }}>
            {session.email}
          </div>
        </div>
        <div className="pc-tile">
          <div className="pc-tile-label">Active JIT Grants</div>
          <div className="pc-tile-value">{grants.length}</div>
        </div>
        <div className="pc-tile">
          <div className="pc-tile-label">Open PAM Sessions</div>
          <div className="pc-tile-value">{pamSessions.length}</div>
        </div>
      </div>

      <h2 style={{ fontSize: '16px', marginBottom: '12px' }}>Active Privileged Grants</h2>
      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead>
            <tr>
              <th>Target Resource</th>
              <th>Justification</th>
              <th>Type</th>
              <th>Expires At (UTC)</th>
            </tr>
          </thead>
          <tbody>
            {grants.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ color: 'var(--pc-ink-muted)' }}>
                  No active JIT grants. Request elevation in JIT &amp; Sessions when needed.
                </td>
              </tr>
            ) : (
              grants.map((g) => (
                <tr key={g.id}>
                  <td>{g.targetResource}</td>
                  <td>{g.justification}</td>
                  <td>
                    <span className={`pc-tag ${g.isBreakGlass ? 'pc-tag-danger' : 'pc-tag-success'}`}>
                      {g.isBreakGlass ? 'Break-Glass' : 'JIT Approved'}
                    </span>
                  </td>
                  <td className="pc-mono">{g.expiresAtUtc ?? '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default MyAccessModule;
