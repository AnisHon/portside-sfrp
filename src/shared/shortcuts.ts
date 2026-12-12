import type { ShortcutActionId } from './types.ts';

export const DEFAULT_SHORTCUTS: Record<ShortcutActionId, string> = {
  quickLook: 'Space',
  rename: 'F2',
  newFolder: 'Mod+Shift+N',
  copy: 'Mod+C',
  cut: 'Mod+X',
  selectAll: 'Mod+A',
  delete: 'Delete',
  toggleHidden: 'Mod+Shift+.',
  focusPath: 'Mod+L',
  focusSearch: 'Mod+F',
  newTab: 'Mod+T',
  closeTab: 'Mod+W',
  toggleSplit: 'F3',
  refresh: 'F5',
  properties: 'Mod+I',
  goBack: 'Alt+ArrowLeft',
  goForward: 'Alt+ArrowRight',
  goUp: 'Alt+ArrowUp',
  openInTerminal: 'Mod+Shift+T',
  openSettings: 'Mod+,',
};

export const SHORTCUT_ACTION_ORDER = Object.keys(DEFAULT_SHORTCUTS) as ShortcutActionId[];
