import type { ShortcutActionId } from '../shared/types';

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

export const SHORTCUT_ACTION_ORDER: ShortcutActionId[] = [
  'quickLook',
  'rename',
  'newFolder',
  'copy',
  'cut',
  'selectAll',
  'delete',
  'toggleHidden',
  'focusPath',
  'focusSearch',
  'newTab',
  'closeTab',
  'toggleSplit',
  'refresh',
  'properties',
  'goBack',
  'goForward',
  'goUp',
  'openInTerminal',
  'openSettings',
];

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function getEffectiveShortcuts(
  overrides?: Partial<Record<ShortcutActionId, string>>
): Record<ShortcutActionId, string> {
  const merged = { ...DEFAULT_SHORTCUTS };
  if (overrides) {
    for (const key of SHORTCUT_ACTION_ORDER) {
      const val = overrides[key];
      if (typeof val === 'string' && val.trim()) {
        merged[key] = val.trim();
      }
    }
  }
  return merged;
}

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'OS', 'AltGraph']);

function normalizeKeyToken(rawKey: string, code?: string): string | null {
  if (!rawKey || MODIFIER_KEYS.has(rawKey)) return null;
  if (rawKey === ' ' || code === 'Space') return 'Space';
  if (rawKey === 'Escape') return 'Escape';
  if (rawKey === 'Backspace') return 'Backspace';
  if (rawKey === 'Delete') return 'Delete';
  if (rawKey === 'Enter') return 'Enter';
  if (rawKey === 'Tab') return 'Tab';
  if (rawKey.startsWith('Arrow')) return rawKey;
  if (/^F([1-9]|1[0-2])$/i.test(rawKey)) return rawKey.toUpperCase();
  // Map shifted punctuation back to base key via physical code when helpful
  if (code === 'Period') return '.';
  if (code === 'Comma') return ',';
  if (code === 'Slash') return '/';
  if (code === 'Backslash') return '\\';
  if (code === 'Minus') return '-';
  if (code === 'Equal') return '=';
  if (rawKey.length === 1) return rawKey.toUpperCase();
  return rawKey;
}

export function eventToShortcutCombo(e: KeyboardEvent): string | null {
  const key = normalizeKeyToken(e.key, e.code);
  if (!key) return null;
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('Mod');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function matchesShortcut(e: KeyboardEvent, combo: string | undefined): boolean {
  if (!combo) return false;
  const tokens = combo.split('+').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return false;

  const needMod = tokens.includes('Mod');
  const needAlt = tokens.includes('Alt');
  const needShift = tokens.includes('Shift');
  const targetKey = tokens[tokens.length - 1];

  const hasMod = e.metaKey || e.ctrlKey;
  if (hasMod !== needMod) return false;
  if (e.altKey !== needAlt) return false;
  if (e.shiftKey !== needShift) return false;

  const actualKey = normalizeKeyToken(e.key, e.code);
  if (!actualKey) return false;
  return actualKey.toLowerCase() === targetKey.toLowerCase();
}

export function formatShortcutDisplay(combo: string | undefined, mac = isMacPlatform()): string {
  if (!combo) return '';
  const tokens = combo.split('+').map((t) => t.trim()).filter(Boolean);
  const mapped = tokens.map((tok) => {
    switch (tok) {
      case 'Mod':
        return mac ? '⌘' : 'Ctrl';
      case 'Shift':
        return mac ? '⇧' : 'Shift';
      case 'Alt':
        return mac ? '⌥' : 'Alt';
      case 'ArrowLeft':
        return '←';
      case 'ArrowRight':
        return '→';
      case 'ArrowUp':
        return '↑';
      case 'ArrowDown':
        return '↓';
      case 'Backspace':
        return mac ? '⌫' : 'Backspace';
      case 'Delete':
        return mac ? '⌦' : 'Del';
      case 'Space':
        return 'Space';
      default:
        return tok;
    }
  });
  return mac ? mapped.join('') : mapped.join(' + ');
}
