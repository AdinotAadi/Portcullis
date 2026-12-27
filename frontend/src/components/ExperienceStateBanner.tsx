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
    return <div role="status" className="pc-banner">Loading workspace...</div>;
  }

  if (status === 'offline') {
    return (
      <div role="alert" className="pc-banner pc-banner-error">
        Network unavailable; retry when connection is restored.
        {onRetry && (
          <button type="button" className="pc-btn-secondary" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div role="alert" className="pc-banner pc-banner-error">
        {errorMessage || 'An unexpected error occurred.'}
        {onRetry && (
          <button type="button" className="pc-btn-secondary" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
    );
  }

  if (status === 'partial') {
    return (
      <div role="status" className="pc-banner pc-banner-warning">
        Some microservices are degraded; read-only mode may apply.
      </div>
    );
  }

  return <div role="status" className="pc-banner">No records found.</div>;
}
