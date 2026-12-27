export type AppModuleId =
  | 'my-access'
  | 'jit'
  | 'approvals'
  | 'vault'
  | 'admin'
  | 'audit';

export type ExperienceStatus =
  | 'empty'
  | 'loading'
  | 'offline'
  | 'error'
  | 'partial'
  | 'success';

export interface AppModuleDefinition {
  id: AppModuleId;
  label: string;
  description: string;
}
