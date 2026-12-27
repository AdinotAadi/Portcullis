import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { AuthLoginPanel } from './components/AuthLoginPanel';
import { getTenantSlugFromHost } from './services/tenantHost';

describe('Portcullis Unified React SPA', () => {
  it('extracts tenant slug from subdomain host', () => {
    expect(getTenantSlugFromHost('acme.localhost')).toBe('acme');
    expect(getTenantSlugFromHost('globex.portcullis.io')).toBe('globex');
    expect(getTenantSlugFromHost('localhost')).toBe('default');
  });

  it('renders only authorized modules in the 9-dot App Switcher and lazy-loads selected module', async () => {
    const user = userEvent.setup();
    render(
      <App
        initialAuthenticated
        initialModules={['my-access', 'jit']}
        hostname="acme.localhost"
      />
    );

    expect(screen.getByText('Portcullis (acme)')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open app switcher' }));

    expect(screen.getByRole('menuitem', { name: 'My Access' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'JIT & Sessions' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Credential Vault' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Identity & Policies' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'JIT & Sessions' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'JIT & Sessions' })).toBeInTheDocument();
    });
  });

  it('renders offline and partial experience states', () => {
    const { rerender } = render(
      <App key="offline" initialAuthenticated initialStatus="offline" hostname="acme.localhost" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');

    rerender(<App key="partial" initialAuthenticated initialStatus="partial" hostname="acme.localhost" />);
    expect(screen.getByRole('status')).toHaveTextContent('Some microservices are degraded');
  });

  it('handles password -> TOTP login flow without storing tokens in localStorage', async () => {
    const user = userEvent.setup();
    const onPassword = vi.fn().mockResolvedValue('mfa_required');
    const onTotp = vi.fn().mockResolvedValue(undefined);
    const onPasskey = vi.fn().mockResolvedValue(undefined);

    render(
      <AuthLoginPanel
        tenantSlug="acme"
        onPasswordSubmit={onPassword}
        onTotpSubmit={onTotp}
        onPasskeyLogin={onPasskey}
      />
    );

    await user.type(screen.getByLabelText('Email'), 'alice@acme.io');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(onPassword).toHaveBeenCalledWith('alice@acme.io', 'correct horse battery staple');
    await waitFor(() => {
      expect(screen.getByLabelText('Authenticator Code (TOTP)')).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText('Authenticator Code (TOTP)'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify MFA' }));

    expect(onTotp).toHaveBeenCalledWith('123456');
    expect(window.localStorage.length).toBe(0);
  });
});
