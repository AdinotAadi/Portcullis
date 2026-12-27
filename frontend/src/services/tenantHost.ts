export function getTenantSlugFromHost(hostname: string): string {
  const clean = hostname.trim().toLowerCase();
  const parts = clean.split('.').filter(Boolean);
  if (parts.length < 2) {
    return 'default';
  }
  return parts[0];
}
