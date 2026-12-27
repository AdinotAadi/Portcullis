import { useState, type FormEvent } from 'react';

interface AuthLoginPanelProps {
  tenantSlug: string;
  onPasswordSubmit: (email: string, password: string) => Promise<'mfa_required' | 'authenticated'>;
  onTotpSubmit: (code: string) => Promise<void>;
  onPasskeyLogin: () => Promise<void>;
}

export function AuthLoginPanel({
  tenantSlug,
  onPasswordSubmit,
  onTotpSubmit,
  onPasskeyLogin,
}: AuthLoginPanelProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [step, setStep] = useState<'credentials' | 'totp'>('credentials');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCredentials(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const outcome = await onPasswordSubmit(email, password);
      if (outcome === 'mfa_required') {
        setStep('totp');
      }
    } catch {
      setError('Invalid credentials or MFA');
    } finally {
      setLoading(false);
    }
  }

  async function handleTotp(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await onTotpSubmit(totpCode);
    } catch {
      setError('Invalid credentials or MFA');
    } finally {
      setLoading(false);
    }
  }

  async function handlePasskey() {
    setLoading(true);
    setError(null);
    try {
      await onPasskeyLogin();
    } catch {
      setError('Passkey verification failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section aria-label="Sign in" className="pc-login-wrap">
      <h1>Portcullis</h1>
      <p>Tenant: <strong>{tenantSlug}</strong></p>

      {error && <div role="alert" className="pc-banner pc-banner-error">{error}</div>}

      {step === 'credentials' ? (
        <form onSubmit={handleCredentials}>
          <div className="pc-field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="pc-field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="pc-actions">
            <button type="submit" className="pc-btn-primary" disabled={loading}>
              {loading ? 'Signing in...' : 'Sign in'}
            </button>
            <button type="button" className="pc-btn-secondary" disabled={loading} onClick={handlePasskey}>
              Sign in with Passkey
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={handleTotp}>
          <div className="pc-field">
            <label htmlFor="totp">Authenticator Code (TOTP)</label>
            <input
              id="totp"
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
            />
          </div>
          <div className="pc-actions">
            <button type="submit" className="pc-btn-primary" disabled={loading}>
              {loading ? 'Verifying...' : 'Verify MFA'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
