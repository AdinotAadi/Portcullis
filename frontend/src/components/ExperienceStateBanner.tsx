import type { ExperienceStatus } from '../types/modules';

interface ExperienceStateBannerProps {
  status: ExperienceStatus;
  errorMessage?: string;
  onRetry?: () => void;
}

export function ExperienceStateBanner({ status, errorMessage, onRetry }: ExperienceStateBannerProps) {
  if (status === 'success') {
    return null;
  }

  if (status === 'loading') {
    return <div role="status">Loading workspace...</div>;
  }

  if (status === 'offline') {
    return (
      <div role="alert">
        Network unavailable; retry when connection is restored.
        {onRetry && (
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div role="alert">
        {errorMessage || 'An unexpected error occurred.'}
        {onRetry && (
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (status === 'partial') {
    return (
      <div role="status">
        Some microservices are degraded; read-only mode may apply.
      </div>
    );
  }

  return <div role="status">No records found.</div>;
}
