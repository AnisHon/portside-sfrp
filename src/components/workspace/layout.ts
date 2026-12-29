import type { WorkspaceTab } from './TabBar';
import { defaultPreferences } from '../../shared/preferences';
import type { SessionInfo, ConnectionProfile } from '../../shared/types';

export function makeTab(
  sessionId: string,
  initialPath: string,
  defaults?: { viewMode?: 'list' | 'grid'; showHidden?: boolean }
): WorkspaceTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sessionId,
    path: initialPath,
    history: [initialPath],
    historyIndex: 0,
    viewMode: defaults?.viewMode ?? defaultPreferences.defaultViewMode,
    showHidden: Boolean(defaults?.showHidden),
    sortField: 'name',
    sortDirection: 'asc',
    searchQuery: '',
  };
}

export function snapshotLayout(tabs: WorkspaceTab[], active: string, secondary: WorkspaceTab,
  split: boolean, sessions: SessionInfo[]) {
  const save = (tab: WorkspaceTab) => {
    const profile = tab.sessionId.startsWith('restore:') ? tab.sessionId.slice(8)
      : sessions.find(s => s.sessionId === tab.sessionId)?.profileId;
    if (tab.sessionId !== 'local' && !profile) return null;
    return { profile, path: tab.path, viewMode: tab.viewMode, showHidden: tab.showHidden,
      sortField: tab.sortField, sortDirection: tab.sortDirection };
  };
  return { version: 1, tabs: tabs.map(save), active: tabs.findIndex(t => t.id === active), secondary: save(secondary), split };
}

export function restoreLayout(raw: unknown, profiles: ConnectionProfile[], sessions: SessionInfo[]) {
  const state = raw as ReturnType<typeof snapshotLayout>;
  if (state?.version !== 1 || !Array.isArray(state.tabs)) return null;
  const restore = (value: typeof state.secondary) => {
    if (!value || typeof value.path !== 'string' || !value.path || value.path.includes('\0')) return null;
    const profile = value.profile;
    if (profile && !profiles.some(p => p.id === profile)) return null;
    const id = profile ? sessions.find(s => s.profileId === profile)?.sessionId ?? 'restore:' + profile : 'local';
    const tab = makeTab(id, value.path, { viewMode: value.viewMode === 'grid' ? 'grid' : 'list', showHidden: value.showHidden });
    if (['name', 'size', 'mtime', 'kind', 'permissions'].includes(value.sortField)) tab.sortField = value.sortField;
    if (value.sortDirection === 'desc') tab.sortDirection = 'desc';
    return tab;
  };
  const all = state.tabs.slice(0, 100).map(restore);
  const tabs = all.filter((item): item is WorkspaceTab => !!item);
  return tabs.length ? { tabs, active: all[state.active]?.id ?? tabs[0].id,
    secondary: restore(state.secondary), split: state.split === true } : null;
}
