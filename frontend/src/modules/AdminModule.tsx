import { useEffect, useState, type FormEvent } from 'react';
import { useActiveSession } from '../context/SessionContext';
import { portcullisApi, type WorkloadItem } from '../services/api';

export function AdminModule() {
  const session = useActiveSession();
  const [workloads, setWorkloads] = useState<WorkloadItem[]>([]);
  const [name, setName] = useState('');
  const [kind, setKind] = useState(3);
  const [scopes, setScopes] = useState('vault:secret:read, pam:session:open');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setWorkloads(await portcullisApi.listWorkloads());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load non-human identities');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const created = await portcullisApi.registerWorkload({
        tenantSlug: session.tenantSlug,
        name,
        kind,
        credentialType: 1,
        scopeCeiling: scopes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      });
      setName('');
      setMessage(`Registered SPIFFE workload ${created.spiffeId}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register workload');
    }
  };

  return (
    <section aria-labelledby="admin-heading">
      <div className="pc-page-header">
        <div>
          <h1 id="admin-heading">Identity &amp; Policies</h1>
          <p className="pc-page-subtitle">
            Register SPIFFE workloads &amp; AI Agents with strict scope ceilings for RFC 8693 delegation.
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="pc-banner pc-banner-error">
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="pc-banner">
          {message}
        </div>
      )}

      <form onSubmit={handleRegister} className="pc-tile" style={{ marginBottom: '24px' }}>
        <div className="pc-tile-label" style={{ marginBottom: '12px' }}>
          Register Non-Human Identity (SPIFFE)
        </div>
        <div className="pc-form-row">
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="nhi-name">Workload Name</label>
            <input
              id="nhi-name"
              placeholder="triage-agent"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="nhi-kind">Identity Kind</label>
            <select id="nhi-kind" value={kind} onChange={(e) => setKind(Number(e.target.value))}>
              <option value={1}>Microservice</option>
              <option value={2}>CI/CD Runner</option>
              <option value={3}>AI Agent (HITL-Gated)</option>
            </select>
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="nhi-scopes">Scope Ceiling (CSV)</label>
            <input
              id="nhi-scopes"
              value={scopes}
              onChange={(e) => setScopes(e.target.value)}
              required
            />
          </div>
        </div>
        <button type="submit" className="pc-btn-primary pc-btn-sm">
          Register Workload
        </button>
      </form>

      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead>
            <tr>
              <th>Workload</th>
              <th>SPIFFE ID</th>
              <th>Scope Ceiling</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {workloads.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ color: 'var(--pc-ink-muted)' }}>
                  No non-human identities registered yet.
                </td>
              </tr>
            ) : (
              workloads.map((w) => (
                <tr key={w.id}>
                  <td>{w.name}</td>
                  <td className="pc-mono">{w.spiffeId}</td>
                  <td>
                    <div className="pc-inline-actions">
                      {w.scopeCeiling.map((sc) => (
                        <span key={sc} className="pc-tag pc-tag-info">
                          {sc}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <span className={`pc-tag ${w.isActive ? 'pc-tag-success' : 'pc-tag-danger'}`}>
                      {w.isActive ? 'Active' : 'Disabled'}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default AdminModule;
