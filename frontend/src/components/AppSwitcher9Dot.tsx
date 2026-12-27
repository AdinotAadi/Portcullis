import { useState } from 'react';
import { APP_MODULES } from '../modules/registry';
import type { AppModuleId } from '../types/modules';

interface AppSwitcher9DotProps {
  allowedModules: readonly AppModuleId[];
  activeModule: AppModuleId;
  onSelectModule: (moduleId: AppModuleId) => void;
}

export function AppSwitcher9Dot({ allowedModules, activeModule, onSelectModule }: AppSwitcher9DotProps) {
  const [open, setOpen] = useState(false);
  const visibleModules = APP_MODULES.filter((m) => allowedModules.includes(m.id));

  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      <button
        type="button"
        className="pc-switcher-btn"
        aria-label="Open app switcher"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
      >
        ::: Apps
      </button>

      {open && (
        <div role="menu" className="pc-switcher-menu" aria-label="Authorized applications">
          {visibleModules.length === 0 ? (
            <p>No authorized modules assigned.</p>
          ) : (
            visibleModules.map((mod) => (
              <button
                key={mod.id}
                type="button"
                role="menuitem"
                className="pc-switcher-item"
                aria-current={mod.id === activeModule ? 'page' : undefined}
                onClick={() => {
                  onSelectModule(mod.id);
                  setOpen(false);
                }}
              >
                <span>{mod.label}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
