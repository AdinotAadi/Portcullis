import { useEffect, useState } from 'react';
import { useActiveSession } from '../context/SessionContext';
import { portcullisApi, type JitRequestItem } from '../services/api';

export function ApprovalsModule() {
  const session = useActiveSession();
  const [requests, setRequests] = useState<JitRequestItem[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const all = await portcullisApi.listJitRequests();
      setRequests(all.filter((r) => String(r.status) === '1' || String(r.status) === 'Pending'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load pending approvals');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleAction = async (id: string, approve: boolean) => {
    setError(null);
    setStatusMsg(null);
    try {
      if (approve) {
        await portcullisApi.approveJit(id, session.userId);
        setStatusMsg(`Approved request ${id}.`);
      } else {
        await portcullisApi.denyJit(id, session.userId);
        setStatusMsg(`Denied request ${id}.`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Four-eyes approval failed (self-approval is blocked)');
    }
  };

  return (
    <section aria-labelledby="approvals-heading">
      <div className="pc-page-header">
        <div>
          <h1 id="approvals-heading">Pending Approvals</h1>
          <p className="pc-page-subtitle">
            Four-eyes peer review queue. Self-approval is enforced as forbidden by PamProxyService.
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="pc-banner pc-banner-error">
          {error}
        </div>
      )}
      {statusMsg && (
        <div role="status" className="pc-banner">
          {statusMsg}
        </div>
      )}

      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead>
            <tr>
              <th>Target Resource</th>
              <th>Requester ID</th>
              <th>Justification</th>
              <th>Duration</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {requests.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ color: 'var(--pc-ink-muted)' }}>
                  No pending JIT requests awaiting approval.
                </td>
              </tr>
            ) : (
              requests.map((r) => (
                <tr key={r.id}>
                  <td>{r.targetResource}</td>
                  <td className="pc-mono">{r.requesterId}</td>
                  <td>{r.justification}</td>
                  <td>{r.requestedDurationMinutes}m</td>
                  <td>
                    <div className="pc-inline-actions">
                      <button
                        type="button"
                        className="pc-btn-primary pc-btn-sm"
                        onClick={() => void handleAction(r.id, true)}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="pc-btn-danger"
                        onClick={() => void handleAction(r.id, false)}
                      >
                        Deny
                      </button>
                    </div>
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

export default ApprovalsModule;
