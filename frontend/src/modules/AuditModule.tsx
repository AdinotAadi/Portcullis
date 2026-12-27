import { useEffect, useState } from 'react';
import { portcullisApi, type AuditLogItem, type WormVerifyResult } from '../services/api';

export function AuditModule() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [worm, setWorm] = useState<WormVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setLogs(await portcullisApi.listAuditLogs());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach AuditService');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleVerifyWorm = async () => {
    setError(null);
    try {
      setWorm(await portcullisApi.verifyAuditWorm());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'WORM verification failed');
    }
  };

  return (
    <section aria-labelledby="audit-heading">
      <div className="pc-page-header">
        <div>
          <h1 id="audit-heading">Audit Log</h1>
          <p className="pc-page-subtitle">
            Tamper-evident SHA-256 hash-chained log stream with external WORM anchor verification.
          </p>
        </div>
        <button type="button" className="pc-btn-secondary pc-btn-sm" onClick={() => void handleVerifyWorm()}>
          Verify WORM Integrity
        </button>
      </div>

      {error && (
        <div role="alert" className="pc-banner pc-banner-error">
          {error}
        </div>
      )}

      {worm && (
        <div role="status" className={`pc-banner ${worm.isValid ? '' : 'pc-banner-error'}`}>
          {worm.isValid
            ? `WORM Integrity Verified (Local Seq: ${worm.localMaxSequence}, WORM Seq: ${worm.replicatedSequence}).`
            : `Integrity Violation: ${worm.failureReason}`}
        </div>
      )}

      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead>
            <tr>
              <th>Seq</th>
              <th>Event Type</th>
              <th>Target</th>
              <th>Actor</th>
              <th>Occurred (UTC)</th>
              <th>SHA-256 Entry Hash</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--pc-ink-muted)' }}>
                  No audit events recorded yet.
                </td>
              </tr>
            ) : (
              logs.map((a) => (
                <tr key={a.id}>
                  <td>#{a.sequenceNumber}</td>
                  <td>
                    <span className="pc-tag pc-tag-info">{a.eventType}</span>
                  </td>
                  <td>{a.targetResource}</td>
                  <td className="pc-mono">{a.actorId}</td>
                  <td className="pc-mono">{a.occurredAtUtc}</td>
                  <td className="pc-mono">{a.entryHash.slice(0, 16)}...</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default AuditModule;
