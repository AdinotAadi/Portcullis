import { createContext, useContext } from 'react';

export interface ActiveSession {
  tenantId: string;
  userId: string;
  email: string;
  tenantSlug: string;
}

export const SessionContext = createContext<ActiveSession>({
  tenantId: '00000000-0000-0000-0000-000000000000',
  userId: '00000000-0000-0000-0000-000000000000',
  email: 'admin@demo.portcullis.local',
  tenantSlug: 'demo'
});

export function useActiveSession(): ActiveSession {
  return useContext(SessionContext);
}
