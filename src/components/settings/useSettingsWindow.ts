import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n';
import type { SettingsSection } from './SettingsModal';

export function useSettingsWindow(notify: (message: string, tone: 'error') => void) {
  const { t } = useI18n();
  const [settingsModal, setSettingsModal] = useState<{
    open: boolean;
    component?: typeof import('./SettingsModal').SettingsModal;
    initialSection: SettingsSection;
    started: number;
  }>({ open: false, initialSection: 'general', started: 0 });
  const SettingsModal = settingsModal.component;
  // Load the small settings chunk before creating the portal, avoiding a fallback-only first commit.
  const openSettings = useCallback(async (initialSection: SettingsSection) => {
    const started = performance.now();
    try {
      const { SettingsModal: component } = await import('./SettingsModal');
      setSettingsModal({ open: true, component, initialSection, started });
    } catch {
      notify(t('settingsModal.loadError'), 'error');
    }
  }, [notify, t]);

  return { settingsModal, setSettingsModal, SettingsModal, openSettings };
}
