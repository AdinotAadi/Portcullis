import { useEffect, useState, type FormEvent } from 'react';
import { useActiveSession } from '../context/SessionContext';
import { portcullisApi, type JitRequestItem, type PamSessionItem } from '../services/api';

const TARGET_LABELS: Record<string, string> = {
  '1': 'SSH',
  '2': 'Database',
  '3': 'Cloud',
  '4': 'WebApp'
};

export function JitModule() {
  const session = useActiveSession();
  const [requests, setRequests] = useState<JitRequestItem[]>([]);
  const [pamSessions, setPamSessions] = useState<PamSessionItem[]>([]);
  const [targetType, setTargetType] = useState(1);
  const [targetResource, setTargetResource] = useState('bastion-prod-01');
  const [justification, setJustification] = useState('INC-2026: Inspect service logs');
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [reqs, sess] = await Promise.all([
        portcullisApi.listJitRequests(),
        portcullisApi.listSessions()
      ]);
      setRequests(reqs);
      setPamSessions(sess);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach PAM Proxy service');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleSubmitJit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const created = await portcullisApi.submitJitRequest({
        requesterId: session.userId,
        targetType,
        targetResource,
        vaultSecretId: '00000000-0000-0000-0000-000000000001',
        justification,
        requestedDurationMinutes: durationMinutes
      });
      setMessage(`Submitted JIT request ${created.id} (Pending four-eyes approval).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit JIT request');
    }
  };

  const handleBreakGlass = async () => {
    setError(null);
    setMessage(null);
    try {
      const grant = await portcullisApi.invokeBreakGlass({
        responderId: session.userId,
        targetType,
        targetResource,
        vaultSecretId: '00000000-0000-0000-0000-000000000001',
        incidentJustification: justification,
        durationMinutes: Math.min(durationMinutes, 30)
      });
      setMessage(`Break-Glass grant ${grant.id} activated (30-min max TTL, CRITICAL audit logged).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invoke Break-Glass');
    }
  };

  return (
    <section aria-labelledby="jit-heading">
      <div className="pc-page-header">
        <div>
          <h1 id="jit-heading">JIT &amp; Sessions</h1>
          <p className="pc-page-subtitle">
            Request Just-in-Time elevation, invoke emergency Break-Glass, and manage proxied sessions.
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

      <form onSubmit={handleSubmitJit} className="pc-tile" style={{ marginBottom: '24px' }}>
        <div className="pc-tile-label" style={{ marginBottom: '12px' }}>
          New Privileged Access Request
        </div>
        <div className="pc-form-row">
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="jit-target-type">Target Protocol</label>
            <select
              id="jit-target-type"
              value={targetType}
              onChange={(e) => setTargetType(Number(e.target.value))}
            >
              <option value={1}>SSH Bastion</option>
              <option value={2}>Database (MySQL/Postgres)</option>
              <option value={3}>Cloud IAM Role</option>
              <option value={4}>Internal WebApp</option>
            </select>
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="jit-resource">Target Resource</label>
            <input
              id="jit-resource"
              value={targetResource}
              onChange={(e) => setTargetResource(e.target.value)}
              required
            />
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="jit-duration">Duration (min)</label>
            <input
              id="jit-duration"
              type="number"
              min={1}
              max={480}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value))}
              required
            />
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="jit-reason">Justification</label>
            <input
              id="jit-reason"
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
              required
            />
          </div>
        </div>
        <div className="pc-inline-actions">
          <button type="submit" className="pc-btn-primary pc-btn-sm">
            Submit JIT Request
          </button>
          <button type="button" className="pc-btn-danger" onClick={() => void handleBreakGlass()}>
            Emergency Break-Glass (Max 30m)
          </button>
        </div>
      </form>

      <h2 style={{ fontSize: '16px', marginBottom: '12px' }}>JIT Access Requests</h2>
      <div className="pc-table-wrap" style={{ marginBottom: '24px' }}>
        <table className="pc-table">
          <thead>
            <tr>
              <th>Protocol</th>
              <th>Resource</th>
              <th>Justification</th>
              <th>Duration</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {requests.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ color: 'var(--pc-ink-muted)' }}>
                  No JIT requests recorded yet.
                </td>
              </tr>
            ) : (
              requests.map((r) => (
                <tr key={r.id}>
                  <td>{TARGET_LABELS[String(r.targetType)] ?? String(r.targetType)}</td>
                  <td>{r.targetResource}</td>
                  <td>{r.justification}</td>
                  <td>{r.requestedDurationMinutes}m</td>
                  <td>
                    <span className={`pc-tag ${r.isBreakGlass ? 'pc-tag-danger' : 'pc-tag-info'}`}>
                      {String(r.status)}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <h2 style={{ fontSize: '16px', marginBottom: '12px' }}>Recorded PAM Sessions</h2>
      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead>
            <tr>
              <th>Resource</th>
              <th>Started (UTC)</th>
              <th>Termination</th>
              <th>SHA-256 Digest</th>
            </tr>
          </thead>
          <tbody>
            {pamSessions.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ color: 'var(--pc-ink-muted)' }}>
                  No PAM proxy sessions opened yet.
                </td>
              </tr>
            ) : (
              pamSessions.map((s) => (
                <tr key={s.sessionId}>
                  <td>{s.targetResource}</td>
                  <td className="pc-mono">{s.startedAtUtc}</td>
                  <td>{s.terminationReason ?? 'Active'}</td>
                  <td className="pc-mono">{s.recordingHashSha256 ?? '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default JitModule;
