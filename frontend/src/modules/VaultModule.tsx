import { useEffect, useState, type FormEvent } from 'react';
import { useActiveSession } from '../context/SessionContext';
import { portcullisApi, type VaultSecretMetadata } from '../services/api';

const TARGET_TYPES: Record<string, string> = {
  '1': 'SSH Key',
  '2': 'Database',
  '3': 'Cloud Role',
  '4': 'WebApp Token'
};

export function VaultModule() {
  const session = useActiveSession();
  const [secrets, setSecrets] = useState<VaultSecretMetadata[]>([]);
  const [name, setName] = useState('');
  const [targetType, setTargetType] = useState(2);
  const [plaintext, setPlaintext] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setSecrets(await portcullisApi.listSecrets(session.tenantId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach VaultService');
    }
  };

  useEffect(() => {
    void load();
  }, [session.tenantId]);

  const handleStore = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const created = await portcullisApi.storeSecret(session.tenantId, name, targetType, plaintext);
      setName('');
      setPlaintext('');
      setMessage(`Encrypted and stored '${created.name}' (KEK v${created.keyVersion}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to store secret');
    }
  };

  const handleRotateSecret = async (secretId: string) => {
    setError(null);
    setMessage(null);
    try {
      const rotated = await portcullisApi.rotateSecret(session.tenantId, secretId);
      setMessage(`Rotated '${rotated.name}' to Secret v${rotated.secretVersion}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate secret');
    }
  };

  const handleRotateKek = async () => {
    setError(null);
    setMessage(null);
    try {
      const summary = await portcullisApi.rotateKek(session.tenantId);
      setMessage(
        `Zero-downtime KEK rotation complete: KEK v${summary.newKeyVersion}, re-wrapped ${summary.rewrappedSecretCount} DEK(s).`
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate tenant KEK');
    }
  };

  return (
    <section aria-labelledby="vault-heading">
      <div className="pc-page-header">
        <div>
          <h1 id="vault-heading">Credential Vault</h1>
          <p className="pc-page-subtitle">
            NIST SP 800-57 AES-256-GCM envelope encryption. Plaintext secrets are never returned in list views.
          </p>
        </div>
        <button type="button" className="pc-btn-secondary pc-btn-sm" onClick={() => void handleRotateKek()}>
          Rotate Tenant KEK
        </button>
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

      <form onSubmit={handleStore} className="pc-tile" style={{ marginBottom: '24px' }}>
        <div className="pc-tile-label" style={{ marginBottom: '12px' }}>
          Store New Envelope-Encrypted Secret
        </div>
        <div className="pc-form-row">
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="vault-name">Secret Name</label>
            <input
              id="vault-name"
              placeholder="prod-mysql-primary"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="vault-target">Target Category</label>
            <select
              id="vault-target"
              value={targetType}
              onChange={(e) => setTargetType(Number(e.target.value))}
            >
              <option value={1}>SSH Key</option>
              <option value={2}>Database</option>
              <option value={3}>Cloud Role</option>
              <option value={4}>WebApp Token</option>
            </select>
          </div>
          <div className="pc-field" style={{ marginBottom: 0 }}>
            <label htmlFor="vault-secret">Secret Value</label>
            <input
              id="vault-secret"
              type="password"
              value={plaintext}
              onChange={(e) => setPlaintext(e.target.value)}
              required
            />
          </div>
        </div>
        <button type="submit" className="pc-btn-primary pc-btn-sm">
          Encrypt &amp; Store Secret
        </button>
      </form>

      <div className="pc-table-wrap">
        <table className="pc-table">
          <thead>
            <tr>
              <th>Secret Name</th>
              <th>Target</th>
              <th>KEK Version</th>
              <th>Secret Version</th>
              <th>Updated (UTC)</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {secrets.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--pc-ink-muted)' }}>
                  No secrets stored in this tenant silo yet.
                </td>
              </tr>
            ) : (
              secrets.map((s) => (
                <tr key={s.secretId}>
                  <td>{s.name}</td>
                  <td>{TARGET_TYPES[String(s.targetType)] ?? String(s.targetType)}</td>
                  <td>v{s.keyVersion}</td>
                  <td>v{s.secretVersion}</td>
                  <td className="pc-mono">{s.updatedAtUtc}</td>
                  <td>
                    <button
                      type="button"
                      className="pc-btn-secondary pc-btn-sm"
                      onClick={() => void handleRotateSecret(s.secretId)}
                    >
                      Rotate Secret
                    </button>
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

export default VaultModule;
