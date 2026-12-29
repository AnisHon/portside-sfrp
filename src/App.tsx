import { FileTools } from './components/workspace/FileTools';
import { makeTab, restoreLayout, snapshotLayout } from './components/workspace/layout';
import { useActivity } from './components/workspace/useActivity';
import { usePreviewWindows } from './components/preview/usePreviewWindows';
import { useSettingsWindow } from './components/settings/useSettingsWindow';
import { useReconnect } from './components/connections/useReconnect';
import { translator } from './i18n/messages';
import { defaultPreferences } from './shared/preferences';
import { NativeWindow } from './components/common/NativeWindow';
import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api/client';
import { BackgroundMediaDock } from './components/preview/BackgroundMediaDock';
import { ConnectionModal } from './components/connections/ConnectionModal';
import { FilePane, type InternalDragPayload } from './components/workspace/FilePane';
import { HostKeyModal } from './components/connections/HostKeyModal';
import type { MediaPlaybackSnapshot } from './components/preview/MediaPlayer';
import { PropertiesModal } from './components/workspace/PropertiesModal';
import { QuickLookPanel } from './components/preview/QuickLookPanel';
import { NamePromptModal } from './components/workspace/NamePromptModal';
import { Sidebar } from './components/workspace/Sidebar';
import { TabBar, type WorkspaceTab } from './components/workspace/TabBar';
import { TransferDrawer } from './components/workspace/TransferDrawer';
import { SafetyStatusModal, WriteAuthModal } from './components/safety/WriteAuthModal';
import { useI18n } from './i18n';
import type {
  ConflictAction,
  ConnectionPayload,
  ConnectionProfile,
  FileEntry,
  FileOpenPreferences,
  HostKeyChallenge,
  OpenMode,
  SafetyPrepareRequest,
  SafetyStatusResponse,
  SandboxStatus,
  SearchJob,
  SessionInfo,
  SystemInfo,
  ThemeMode,
} from './shared/types';
import { recordDuration } from './utils/diagnostics';
import { getParentPath, resolveEffectiveOpenMode } from './utils/format';
import { getEffectiveShortcuts, matchesShortcut } from './utils/shortcuts';

const PreviewModal = lazy(async () => ({
  default: (await import('./components/preview/PreviewModal')).PreviewModal,
}));
interface ClipboardData {
  mode: 'copy' | 'cut';
  sessionId: string;
  paths: string[];
}

interface ToastMessage {
  id: number;
  text: string;
  tone: 'info' | 'error';
}

function normalizePath(p: string): string {
  if (!p) return '/';
  const u = p.replace(/\\/g, '/');
  return u === '/' ? '/' : u.replace(/\/+$/, '');
}

export default function App() {
  const { locale, setLocale, t } = useI18n();
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [themePreview, setThemePreview] = useState<ThemeMode | null>(null);

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [savedConnections, setSavedConnections] = useState<ConnectionProfile[]>([]);
  const [sshConfigConnections, setSshConfigConnections] = useState<ConnectionProfile[]>([]);
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);
  const [sandboxBusy, setSandboxBusy] = useState(false);

  const [tabs, setTabs] = useState<WorkspaceTab[]>(() => [makeTab('local', '/')]);
  const [activeTabId, setActiveTabId] = useState<string>(() => '');
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [secondaryTab, setSecondaryTab] = useState<WorkspaceTab>(() => makeTab('local', '/'));
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary');

  const [selectedPrimary, setSelectedPrimary] = useState<string[]>([]);
  const [selectedSecondary, setSelectedSecondary] = useState<string[]>([]);
  const [clipboard, setClipboard] = useState<ClipboardData | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Signals for keyboard shortcuts inside active pane
  const [focusPathSignal, setFocusPathSignal] = useState(0);
  const [focusSearchSignal, setFocusSearchSignal] = useState(0);
  const [renameSignal, setRenameSignal] = useState(0);

  // Visible entries & anchor/focus selection refs per pane for keyboard navigation (Cmd+A, Shift+Arrow, Space)
  const primaryEntriesRef = useRef<FileEntry[]>([]);
  const secondaryEntriesRef = useRef<FileEntry[]>([]);
  const primaryAnchorRef = useRef<string | null>(null);
  const primaryFocusRef = useRef<string | null>(null);
  const secondaryAnchorRef = useRef<string | null>(null);
  const secondaryFocusRef = useRef<string | null>(null);

  // Modals & Lightweight Quick Look / Background Media
  const [connectionModal, setConnectionModal] = useState<{
    open: boolean;
    profile: ConnectionProfile | null;
    busy: boolean;
    error: string | null;
  }>({ open: false, profile: null, busy: false, error: null });
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [hostKeyChallenge, setHostKeyChallenge] = useState<{
    challenge: HostKeyChallenge;
    busy: boolean;
  } | null>(null);
  const { previews, setPreviews, previewBlocking, quickLookTarget, setQuickLookTarget,
    backgroundMedia, setBackgroundMedia } = usePreviewWindows();
  const [preferences, setPreferences] = useState<FileOpenPreferences>(() => {
    let initialTheme: ThemeMode = 'system';
    try {
      const stored = localStorage.getItem('portside-theme');
      if (stored === 'light' || stored === 'dark' || stored === 'system') {
        initialTheme = stored;
      }
    } catch {
      // Ignore
    }
    return { ...defaultPreferences, theme: initialTheme };
  });
  const [propertiesTarget, setPropertiesTarget] = useState<{
    sessionId: string;
    entries: FileEntry[];
    initialTab: 'info' | 'chmod';
  } | null>(null);
  const [namePrompt, setNamePrompt] = useState<{
    kind: 'folder' | 'file';
    sessionId: string;
    parentPath: string;
  } | null>(null);

  // Hard Read-Only Safety Lock State & Scoped Temporary Authorization Modal
  const [safetyStatus, setSafetyStatus] = useState<SafetyStatusResponse | null>(null);
  const [safetyStatusOpen, setSafetyStatusOpen] = useState(false);
  const authorizationPending = useRef(false);
  const [writeAuthDialog, setWriteAuthDialog] = useState<{
    request: SafetyPrepareRequest;
    resolve: (token: string | null) => void;
  } | null>(null);

  // Transfers, Searches & Notifications
  const [transfersExpanded, setTransfersExpanded] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  // Track OS dark-mode preference
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const effectiveThemeMode: ThemeMode = themePreview ?? preferences.theme ?? defaultPreferences.theme;
  const darkMode =
    effectiveThemeMode === 'dark' || (effectiveThemeMode === 'system' && systemPrefersDark);

  // Apply dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('portside-theme', preferences.theme ?? defaultPreferences.theme);
    } catch {
      // Ignore storage failures
    }
  }, [darkMode, preferences.theme]);

  const effectiveShortcuts = useMemo(
    () => getEffectiveShortcuts(preferences.shortcuts),
    [preferences.shortcuts]
  );

  const rowDensity = preferences.rowDensity ?? defaultPreferences.rowDensity;
  const springLoadedDelayMs = preferences.springLoadedDelayMs ?? defaultPreferences.springLoadedDelayMs;
  const showSandboxServer = Boolean(preferences.showSandboxServer);
  const resolvedDefaultConflict: ConflictAction | undefined =
    preferences.defaultConflictPolicy && preferences.defaultConflictPolicy !== 'ask'
      ? preferences.defaultConflictPolicy
      : undefined;

  const notify = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const { settingsModal, setSettingsModal, SettingsModal, openSettings } = useSettingsWindow(notify);

  const refreshSafetyStatus = useCallback(() => {
    api
      .getSafetyStatus()
      .then((st) => setSafetyStatus(st))
      .catch(() => {});
  }, []);

  const requestWriteAuthorization = useCallback(
    (request: SafetyPrepareRequest): Promise<string | null> => {
      // Independent preview windows can request a write concurrently.
      if (authorizationPending.current) return Promise.resolve(null);
      authorizationPending.current = true;
      return new Promise((resolve) => {
        setWriteAuthDialog({
          request,
          resolve: token => {
            authorizationPending.current = false;
            resolve(token);
          },
        });
      });
    },
    []
  );

  const handleRevokeAllSafetyGrants = useCallback(async () => {
    try {
      const res = await api.revokeAllWriteGrants();
      setSafetyStatus(res.status);
      notify(t('toast.safetyRevokedAll', { count: res.revokedCount }));
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toast.safetyRevokeFailed'), 'error');
    }
  }, [notify, t]);

  const refreshMetadata = useCallback(async () => {
    const [sys, conns, sessList, sb, prefs, safety] = await Promise.all([
      api.getSystemInfo(),
      api.listConnections(),
      api.listSessions(),
      api.getSandboxStatus(),
      api.getPreferences().catch(() => null),
      api.getSafetyStatus().catch(() => null),
    ]);
    setSystemInfo(sys);
    setSavedConnections(conns.saved);
    setSshConfigConnections(conns.sshConfig);
    setSessions(sessList);
    setSandboxStatus(sb);
    if (safety) setSafetyStatus(safety);
    if (prefs) {
      setPreferences(prefs);
      if (prefs.locale) {
        setLocale(prefs.locale);
      }
    }
    return { sys, sessList, prefs, conns };
  }, [setLocale]);

  const [layoutReady, setLayoutReady] = useState(false);
  // Initial bootstrap
  useEffect(() => {
    let disposed = false;
    Promise.all([refreshMetadata(), window.portsideDesktop?.workspace().catch(() => null)])
      .then(([{ sys, prefs, sessList, conns }, layout]) => {
        if (disposed) return;
        const saved = prefs?.restoreWorkspace === false ? null : restoreLayout(layout, [...conns.saved, ...conns.sshConfig], sessList);
        const defaults = {
          viewMode: prefs?.defaultViewMode ?? defaultPreferences.defaultViewMode,
          showHidden: Boolean(prefs?.defaultShowHidden),
        };
        const initial = makeTab('local', sys.homedir, defaults);
        setSplitEnabled(saved?.split ?? prefs?.startSplit ?? defaultPreferences.startSplit);
        setTransfersExpanded(prefs?.expandTransfers ?? defaultPreferences.expandTransfers);
        setTabs(saved?.tabs ?? [initial]);
        setActiveTabId(saved?.active ?? initial.id);
        setSecondaryTab(saved?.secondary ?? makeTab('local', sys.homedir, defaults));
        setLayoutReady(true);
      })
      .catch((err) => {
        notify(err instanceof Error ? err.message : t('toast.initFailed'), 'error');
      });
    return () => { disposed = true; };
  }, [refreshMetadata, notify]);

  useEffect(() => {
    if (!layoutReady || !window.portsideDesktop) return;
    if (preferences.restoreWorkspace === false) {
      window.portsideDesktop.saveWorkspace({ version: 1, tabs: [] });
      return;
    }
    const save = () => window.portsideDesktop?.saveWorkspace(
      snapshotLayout(tabs, activeTabId, secondaryTab, splitEnabled, sessions));
    const timer = setTimeout(save, 220);
    window.addEventListener('pagehide', save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', save);
    };
  }, [layoutReady, preferences.restoreWorkspace, tabs, activeTabId, secondaryTab, splitEnabled, sessions]);

  // Subscribe to SSE session lifecycle events (automatic disconnect detection & in-place reconnect)
  useEffect(() => {
    const es = new EventSource('/api/sessions/events');
    es.addEventListener('snapshot', (e) => {
      try {
        const list = JSON.parse((e as MessageEvent).data) as SessionInfo[];
        setSessions(list);
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('update', (e) => {
      try {
        const info = JSON.parse((e as MessageEvent).data) as SessionInfo;
        let wasDisconnected = false;
        let justDisconnected = false;
        setSessions((prev) => {
          const idx = prev.findIndex((s) => s.sessionId === info.sessionId);
          if (idx >= 0) {
            const old = prev[idx];
            if (old.status !== 'disconnected' && info.status === 'disconnected') {
              justDisconnected = true;
            }
            if (
              (old.status === 'disconnected' || old.status === 'reconnecting') &&
              info.status === 'connected'
            ) {
              wasDisconnected = true;
            }
            const next = [...prev];
            next[idx] = info;
            return next;
          }
          return [...prev, info];
        });
        if (justDisconnected) {
          notify(t('toast.sessionDisconnected', { label: info.label }), 'error');
        }
        if (wasDisconnected) {
          setRefreshTick((tick) => tick + 1);
        }
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('removed', (e) => {
      try {
        const { sessionId } = JSON.parse((e as MessageEvent).data) as { sessionId: string };
        setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
      } catch {
        // Ignore parse error
      }
    });
    return () => es.close();
  }, [notify, t]);

  const { transfers, searchJobs, setSearchJobs, registerSearchMatchListener } =
    useActivity(setRefreshTick, refreshSafetyStatus);

  const expandQueue = useCallback(() => {
    if (preferences.expandTransfers ?? defaultPreferences.expandTransfers) setTransfersExpanded(true);
  }, [preferences.expandTransfers]);

  const handleSearchStarted = useCallback((job: SearchJob) => {
    expandQueue();
    setSearchJobs((prev) => (prev.some((j) => j.id === job.id) ? prev : [job, ...prev]));
  }, [expandQueue]);

  const handleCancelSearch = useCallback((id: string) => {
    void api.cancelSearch(id).catch(() => {});
  }, []);

  const handleClearCompletedActivities = useCallback(() => {
    void Promise.all([
      api.clearCompletedTransfers().catch(() => {}),
      api.clearCompletedSearches().catch(() => {}),
    ]);
  }, []);

  const sessionsMap = useMemo(() => {
    const m = new Map<string, SessionInfo>();
    for (const s of sessions) m.set(s.sessionId, s);
    for (const profile of [...savedConnections, ...sshConfigConnections]) {
      const sessionId = 'restore:' + profile.id;
      m.set(sessionId, { ...profile, sessionId, type: 'sftp', label: profile.name, homeDir: profile.initialPath || '/',
        profileId: profile.id, status: 'disconnected', connectedAt: 0 });
    }
    return m;
  }, [sessions, savedConnections, sshConfigConnections]);

  const activePrimaryTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0],
    [tabs, activeTabId]
  );

  const focusedTab = focusedPane === 'secondary' && splitEnabled ? secondaryTab : activePrimaryTab;
  const focusedSelectedPaths =
    focusedPane === 'secondary' && splitEnabled ? selectedSecondary : selectedPrimary;

  const updatePrimaryTab = useCallback(
    (patch: Partial<WorkspaceTab>) => {
      setTabs((prev) =>
        prev.map((t) => (t.id === activePrimaryTab.id ? { ...t, ...patch } : t))
      );
    },
    [activePrimaryTab.id]
  );

  const updateSecondaryTab = useCallback((patch: Partial<WorkspaceTab>) => {
    setSecondaryTab((prev) => ({ ...prev, ...patch }));
  }, []);

  const [linked, setLinked] = useState(false);
  const [differences, setDifferences] = useState(new Map<string, string>());
  useEffect(() => setLinked(false), [activePrimaryTab.id, splitEnabled, secondaryTab.sessionId, activePrimaryTab.sessionId]);

  const mirror = useCallback((pane: 'primary' | 'secondary', next: string, session?: string) => {
    if (!linked || !splitEnabled) return;
    const current = pane === 'primary' ? activePrimaryTab : secondaryTab;
    const peer = pane === 'primary' ? secondaryTab : activePrimaryTab;
    if (session && session !== current.sessionId) return setLinked(false);
    if (next === current.path) return;
    const up = next === getParentPath(current.path);
    const peerEntries = pane === 'primary' ? secondaryEntriesRef.current : primaryEntriesRef.current;
    const name = next.slice(current.path.length).replace(/^[\\/]/, '');
    const match = next.startsWith(current.path) && getParentPath(next) === current.path
      ? peerEntries.find(e => e.kind === 'directory' && e.name === name && getParentPath(e.path) === peer.path)
      : undefined;
    const path = up ? getParentPath(peer.path) : match?.path;
    if (!path || path === peer.path) {
      setLinked(false);
      notify(t('tools.unlinked'));
      return;
    }
    const patch = { path, history: [...peer.history.slice(0, peer.historyIndex + 1), path],
      historyIndex: peer.historyIndex + 1, searchQuery: '' };
    if (pane === 'primary') {
      updateSecondaryTab(patch);
      setSelectedSecondary([]);
    } else {
      updatePrimaryTab(patch);
      setSelectedPrimary([]);
    }
  }, [linked, splitEnabled, activePrimaryTab, secondaryTab, updatePrimaryTab, updateSecondaryTab, notify, t]);

  const navigatePane = useCallback(
    (pane: 'primary' | 'secondary', nextPath: string, nextSessionId?: string) => {
      mirror(pane, nextPath, nextSessionId);
      const apply = (tab: WorkspaceTab): WorkspaceTab => {
        const sessId = nextSessionId ?? tab.sessionId;
        if (sessId === tab.sessionId && nextPath === tab.path) return tab;
        const baseHistory =
          sessId === tab.sessionId ? tab.history.slice(0, tab.historyIndex + 1) : [];
        const history = [...baseHistory, nextPath];
        return {
          ...tab,
          sessionId: sessId,
          path: nextPath,
          history,
          historyIndex: history.length - 1,
          searchQuery: '',
        };
      };

      if (pane === 'secondary') {
        setSecondaryTab(apply);
        setSelectedSecondary([]);
      } else {
        setTabs((prev) => prev.map((t) => (t.id === activePrimaryTab.id ? apply(t) : t)));
        setSelectedPrimary([]);
      }
    },
    [activePrimaryTab.id, mirror]
  );

  const goHistory = useCallback(
    (pane: 'primary' | 'secondary', delta: -1 | 1) => {
      const current = pane === 'primary' ? activePrimaryTab : secondaryTab;
      const next = current.history[current.historyIndex + delta];
      if (next) mirror(pane, next);
      const apply = (tab: WorkspaceTab): WorkspaceTab => {
        const nextIdx = tab.historyIndex + delta;
        if (nextIdx < 0 || nextIdx >= tab.history.length) return tab;
        return {
          ...tab,
          historyIndex: nextIdx,
          path: tab.history[nextIdx],
          searchQuery: '',
        };
      };
      if (pane === 'secondary') {
        setSecondaryTab(apply);
        setSelectedSecondary([]);
      } else {
        setTabs((prev) => prev.map((t) => (t.id === activePrimaryTab.id ? apply(t) : t)));
        setSelectedPrimary([]);
      }
    },
    [activePrimaryTab, secondaryTab, mirror]
  );

  const openSessionInFocusedPane = useCallback(
    (session: SessionInfo) => {
      setSessions((prev) => {
        const idx = prev.findIndex((s) => s.sessionId === session.sessionId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = session;
          return next;
        }
        return [...prev, session];
      });
      const pending = 'restore:' + session.profileId;
      const restored = tabs.find(tab => tab.sessionId === pending);
      if (session.profileId && (restored || secondaryTab.sessionId === pending)) {
        const attach = (tab: WorkspaceTab) => tab.sessionId === pending ? { ...tab, sessionId: session.sessionId } : tab;
        setTabs(prev => prev.map(attach));
        setSecondaryTab(attach);
        if (restored) setActiveTabId(restored.id);
        return;
      }
      if (focusedPane === 'secondary' && splitEnabled) {
        navigatePane('secondary', session.homeDir, session.sessionId);
      } else {
        const existingTab = tabs.find((tab) => tab.sessionId === session.sessionId);
        if (existingTab) {
          setActiveTabId(existingTab.id);
          setSelectedPrimary([]);
          setFocusedPane('primary');
          return;
        }
        const newTab = makeTab(session.sessionId, session.homeDir, {
          viewMode: preferences.defaultViewMode,
          showHidden: preferences.defaultShowHidden,
        });
        setTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.id);
        setSelectedPrimary([]);
        setFocusedPane('primary');
      }
    },
    [
      focusedPane,
      splitEnabled,
      navigatePane,
      secondaryTab.sessionId,
      tabs,
      preferences.defaultViewMode,
      preferences.defaultShowHidden,
    ]
  );

  const handleReconnectSession = useCallback(
    async (sessionId: string) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.sessionId === sessionId ? { ...s, status: 'reconnecting' } : s
        )
      );
      try {
        const res = await api.reconnectSession(sessionId);
        if (res.status === 'host_key_required') {
          setHostKeyChallenge({ challenge: res.challenge, busy: false });
        } else {
          setSessions((prev) => {
            const idx = prev.findIndex((s) => s.sessionId === res.session.sessionId);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = res.session;
              return next;
            }
            return [...prev, res.session];
          });
          setRefreshTick((tick) => tick + 1);
          notify(t('toast.reconnected', { label: res.session.label }));
        }
      } catch (err) {
        setSessions((prev) =>
          prev.map((s) =>
            s.sessionId === sessionId ? { ...s, status: 'disconnected' } : s
          )
        );
        notify(err instanceof Error ? err.message : t('toast.reconnectFailed'), 'error');
      }
    },
    [notify, t]
  );

  useReconnect(sessions, preferences.reconnectAttempts, !!hostKeyChallenge, handleReconnectSession);

  const handleConnectPayload = async (payload: ConnectionPayload, saveFirst: boolean) => {
    setConnectionModal((prev) => ({ ...prev, busy: true, error: null }));
    try {
      let effectivePayload = payload;
      if (saveFirst) {
        const saved = await api.saveConnection(payload);
        effectivePayload = { ...payload, id: saved.id };
        const conns = await api.listConnections();
        setSavedConnections(conns.saved);
        setSshConfigConnections(conns.sshConfig);
      }
      const res = await api.connectSession(effectivePayload);
      setConnectionModal({ open: false, profile: null, busy: false, error: null });
      if (res.status === 'host_key_required') {
        setHostKeyChallenge({ challenge: res.challenge, busy: false });
      } else {
        openSessionInFocusedPane(res.session);
        notify(t('toast.connected', { label: res.session.label }));
      }
    } catch (err) {
      setConnectionModal((prev) => ({
        ...prev,
        busy: false,
        error: err instanceof Error ? err.message : t('toast.connectFailed'),
      }));
    }
  };

  const handleConnectProfile = async (profile: ConnectionProfile) => {
    // Reuse or reconnect existing session for the same profile
    const existing = sessions.find((s) => s.profileId === profile.id);
    if (existing) {
      if (existing.status === 'disconnected') {
        openSessionInFocusedPane(existing);
        void handleReconnectSession(existing.sessionId);
        return;
      }
      openSessionInFocusedPane(existing);
      return;
    }

    setConnectingId(profile.id);
    try {
      const res = await api.connectSession({
        id: profile.id,
        name: profile.name,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        authMethod: profile.authMethod,
        identityFile: profile.identityFile,
        proxyJump: profile.proxyJump,
        initialPath: profile.initialPath,
        forwardAgent: profile.forwardAgent,
      });
      if (res.status === 'host_key_required') {
        setHostKeyChallenge({ challenge: res.challenge, busy: false });
      } else {
        openSessionInFocusedPane(res.session);
        notify(t('toast.connected', { label: res.session.label }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('toast.connectFailed');
      notify(msg, 'error');
      // Open connection dialog prefilled so user can supply password/key if needed
      setConnectionModal({ open: true, profile, busy: false, error: msg });
    } finally {
      setConnectingId(null);
    }
  };

  const reconnectTab = (id: string) => {
    if (!id.startsWith('restore:')) return void handleReconnectSession(id);
    const profile = [...savedConnections, ...sshConfigConnections].find(p => p.id === id.slice(8));
    if (profile) void handleConnectProfile(profile);
  };

  const handleResolveHostKey = async (
    accept: boolean,
    saveToKnownHosts: boolean,
    replaceExisting: boolean
  ) => {
    if (!hostKeyChallenge) return;
    setHostKeyChallenge((prev) => (prev ? { ...prev, busy: true } : null));
    try {
      const res = await api.resolveHostKey({
        challengeId: hostKeyChallenge.challenge.challengeId,
        accept,
        saveToKnownHosts,
        replaceExisting,
      });
      setHostKeyChallenge(null);
      if (res.accepted && res.session) {
        openSessionInFocusedPane(res.session);
        notify(t('toast.hostKeyVerified', { label: res.session.label }));
      } else {
        notify(t('toast.hostKeyRejected'));
      }
    } catch (err) {
      setHostKeyChallenge(null);
      notify(err instanceof Error ? err.message : t('toast.hostKeyFailed'), 'error');
    }
  };

  const handleStartAndConnectSandbox = async () => {
    setSandboxBusy(true);
    try {
      const sb = await api.startSandbox();
      setSandboxStatus(sb);
      const existing = sessions.find((s) => s.profileId === sb.profileId);
      if (existing) {
        if (existing.status === 'disconnected') {
          openSessionInFocusedPane(existing);
          await handleReconnectSession(existing.sessionId);
          return;
        }
        openSessionInFocusedPane(existing);
        return;
      }
      const res = await api.connectSession({
        id: sb.profileId,
        name: t('app.sandboxName'),
        host: sb.host,
        port: sb.port,
        username: sb.username,
        authMethod: 'password',
      });
      if (res.status === 'host_key_required') {
        setHostKeyChallenge({ challenge: res.challenge, busy: false });
      } else {
        openSessionInFocusedPane(res.session);
        notify(t('toast.sandboxConnected', { port: sb.port }));
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toast.sandboxStartFailed'), 'error');
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleStopSandbox = async () => {
    try {
      // Disconnect any active sandbox sessions
      for (const s of sessions) {
        if (s.profileId === sandboxStatus?.profileId) {
          await api.disconnectSession(s.sessionId);
        }
      }
      const sb = await api.stopSandbox();
      setSandboxStatus(sb);
      const sessList = await api.listSessions();
      setSessions(sessList);
      notify(t('toast.sandboxStopped'));
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toast.sandboxStopFailed'), 'error');
    }
  };

  const handleDisconnectSession = async (sessionId: string) => {
    await api.disconnectSession(sessionId);
    setPreviews(current => current.filter(item => item.sessionId !== sessionId));
    setQuickLookTarget(current => current?.sessionId === sessionId ? null : current);
    setBackgroundMedia(current => current?.sessionId === sessionId ? null : current);
    const sessList = await api.listSessions();
    setSessions(sessList);
    const localHome = systemInfo?.homedir || '/';
    setTabs((prev) =>
      prev.map((t) =>
        t.sessionId === sessionId
          ? { ...t, sessionId: 'local', path: localHome, history: [localHome], historyIndex: 0 }
          : t
      )
    );
    if (secondaryTab.sessionId === sessionId) {
      setSecondaryTab((prev) => ({
        ...prev,
        sessionId: 'local',
        path: localHome,
        history: [localHome],
        historyIndex: 0,
      }));
    }
    notify(t('toast.disconnected'));
  };

  const triggerUpload = useCallback(
    async (
      targetSessionId: string,
      targetDir: string,
      files: { file: File; relativePath: string }[]
    ) => {
      if (files.length === 0) return;
      const totalBytes = files.reduce((acc, item) => acc + item.file.size, 0);
      const token = await requestWriteAuthorization({
        operation: 'upload',
        sessionId: targetSessionId,
        targetDir,
        uploadCount: files.length,
        uploadBytes: totalBytes,
        uploadNames: files.slice(0, 8).map((item) => item.relativePath),
      });
      if (!token) return;
      try {
        expandQueue();
        await api.uploadFiles({
          targetSessionId,
          targetDir,
          files,
          conflictPolicy: resolvedDefaultConflict,
          grantToken: token,
        });
        notify(t('toast.uploadQueued', { count: files.length }));
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.uploadStartFailed'), 'error');
      } finally {
        refreshSafetyStatus();
      }
    },
    [notify, requestWriteAuthorization, refreshSafetyStatus, resolvedDefaultConflict, expandQueue, t]
  );

  const triggerCopyOrMove = useCallback(
    async (
      sourceSessionId: string,
      sourcePaths: string[],
      targetSessionId: string,
      targetDir: string,
      mode: 'copy' | 'move'
    ) => {
      let filteredPaths = sourcePaths;
      if (mode === 'move' && sourceSessionId === targetSessionId) {
        const normTarget = normalizePath(targetDir);
        filteredPaths = sourcePaths.filter((srcPath) => {
          const normSrc = normalizePath(srcPath);
          const normParent = normalizePath(getParentPath(srcPath));
          if (normParent === normTarget) return false;
          if (normTarget === normSrc) return false;
          const prefix = normSrc === '/' ? '/' : `${normSrc}/`;
          if (normTarget.startsWith(prefix)) return false;
          return true;
        });
        if (filteredPaths.length === 0) return;
      }

      const token = await requestWriteAuthorization({
        operation: mode,
        sessionId: targetSessionId,
        sourceSessionId,
        paths: filteredPaths,
        targetDir,
      });
      if (!token) return;
      try {
        expandQueue();
        await api.startCopyOrMove({
          sourceSessionId,
          sourcePaths: filteredPaths,
          targetSessionId,
          targetDir,
          mode,
          conflictPolicy: resolvedDefaultConflict,
          grantToken: token,
        });
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.transferStartFailed'), 'error');
      } finally {
        refreshSafetyStatus();
      }
    },
    [notify, requestWriteAuthorization, refreshSafetyStatus, resolvedDefaultConflict, expandQueue, t]
  );

  const handlePasteIntoPane = useCallback(
    async (pane: 'primary' | 'secondary') => {
      const targetTab = pane === 'secondary' ? secondaryTab : activePrimaryTab;
      if (!clipboard || clipboard.paths.length === 0) return;
      const wasCut = clipboard.mode === 'cut';
      let filteredPaths = clipboard.paths;
      if (wasCut && clipboard.sessionId === targetTab.sessionId) {
        const normTarget = normalizePath(targetTab.path);
        filteredPaths = clipboard.paths.filter((srcPath) => {
          const normSrc = normalizePath(srcPath);
          const normParent = normalizePath(getParentPath(srcPath));
          if (normParent === normTarget || normTarget === normSrc) return false;
          const prefix = normSrc === '/' ? '/' : `${normSrc}/`;
          return !normTarget.startsWith(prefix);
        });
        if (filteredPaths.length === 0) {
          setClipboard(null);
          return;
        }
      }

      const token = await requestWriteAuthorization({
        operation: wasCut ? 'move' : 'copy',
        sessionId: targetTab.sessionId,
        sourceSessionId: clipboard.sessionId,
        paths: filteredPaths,
        targetDir: targetTab.path,
      });
      if (!token) return;
      try {
        expandQueue();
        await api.startCopyOrMove({
          sourceSessionId: clipboard.sessionId,
          sourcePaths: filteredPaths,
          targetSessionId: targetTab.sessionId,
          targetDir: targetTab.path,
          mode: wasCut ? 'move' : 'copy',
          conflictPolicy: resolvedDefaultConflict,
          grantToken: token,
        });
        if (wasCut) {
          setClipboard(null);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.transferStartFailed'), 'error');
      } finally {
        refreshSafetyStatus();
      }
    },
    [
      clipboard,
      secondaryTab,
      activePrimaryTab,
      requestWriteAuthorization,
      refreshSafetyStatus,
      resolvedDefaultConflict,
      expandQueue,
      notify,
      t,
    ]
  );

  const handleCreateNameSubmit = async (name: string) => {
    if (!namePrompt) return;
    const { kind, sessionId, parentPath } = namePrompt;
    setNamePrompt(null);
    const token = await requestWriteAuthorization({
      operation: kind === 'folder' ? 'mkdir' : 'create-file',
      sessionId,
      parentPath,
      targetName: name,
    });
    if (!token) return;
    try {
      if (kind === 'folder') {
        await api.mkdir(sessionId, parentPath, name, token);
        notify(t('toast.folderCreated', { name }));
      } else {
        await api.createFile(sessionId, parentPath, name, '', token);
        notify(t('toast.fileCreated', { name }));
      }
      setRefreshTick((tick) => tick + 1);
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toast.createFailed'), 'error');
    } finally {
      refreshSafetyStatus();
    }
  };

  const handleDeleteEntries = useCallback(
    async (sessionId: string, entries: FileEntry[]) => {
      if (entries.length === 0) return;
      const paths = entries.map((e) => e.path);
      const token = await requestWriteAuthorization({
        operation: 'delete',
        sessionId,
        paths,
      });
      if (!token) return;
      try {
        await api.deletePaths(sessionId, paths, token);
        notify(t('toast.deletedItems', { count: entries.length }));
        setSelectedPrimary([]);
        setSelectedSecondary([]);
        setRefreshTick((tick) => tick + 1);
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.deleteFailed'), 'error');
      } finally {
        refreshSafetyStatus();
      }
    },
    [requestWriteAuthorization, refreshSafetyStatus, notify, t]
  );

  const handleRetryTransfer = useCallback(
    async (jobId: string) => {
      const job = transfers.find((j) => j.id === jobId);
      if (!job) return;
      try {
        const target = await api.retryTarget(jobId);
        if (!target) {
          notify(t('transferDrawer.reconnectFirst'), 'error');
          return;
        }
        const op = job.kind === 'upload' ? 'upload' : job.kind === 'move' ? 'move' : 'copy';
        const token = await requestWriteAuthorization({
          operation: op,
          sessionId: target.sessionId,
          sourceSessionId: target.sourceSessionId,
          paths: job.sourcePaths ?? (job.sourcePath ? [job.sourcePath] : undefined),
          targetDir: job.targetPath,
          uploadCount: op === 'upload' ? job.totalFiles : undefined,
          uploadBytes: op === 'upload' ? job.totalBytes : undefined,
        });
        if (!token) return;
        await api.retryTransfer(jobId, token);
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.transferStartFailed'), 'error');
      } finally {
        refreshSafetyStatus();
      }
    },
    [transfers, requestWriteAuthorization, refreshSafetyStatus, notify, t]
  );

  // Cross-app Paste from OS Clipboard (Finder/Dolphin files, screenshots, or text snippets)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const items = Array.from(e.clipboardData?.items || []);
      const files: { file: File; relativePath: string }[] = [];
      for (const item of items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) {
            const name =
              f.name && f.name !== 'image.png'
                ? f.name
                : `clipboard-${Date.now()}.${f.type.split('/')[1] || 'bin'}`;
            files.push({ file: f, relativePath: name });
          }
        }
      }

      if (files.length > 0) {
        e.preventDefault();
        void triggerUpload(focusedTab.sessionId, focusedTab.path, files);
        return;
      }

      if (clipboard && clipboard.paths.length > 0) {
        e.preventDefault();
        void handlePasteIntoPane(focusedPane);
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [focusedTab, focusedPane, clipboard, triggerUpload, handlePasteIntoPane]);

  const handleDownload = useCallback(
    async (sessionId: string, entries: FileEntry[]) => {
      try {
        expandQueue();
        await api.downloadEntries(sessionId, entries);
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.downloadFailed'), 'error');
      }
    },
    [notify, t, expandQueue]
  );

  const openFileEntry = useCallback(
    (
      sessionId: string,
      entry: FileEntry,
      forcedMode?: OpenMode,
      initialMediaState?: Partial<MediaPlaybackSnapshot> | null
    ) => {
      const mode =
        forcedMode && forcedMode !== 'auto'
          ? forcedMode
          : resolveEffectiveOpenMode(entry, preferences);
      if (mode === 'download') {
        void handleDownload(sessionId, [entry]);
        return;
      }
      setQuickLookTarget(null);
      const id = JSON.stringify([sessionId, entry.path]);
      const target = { id, sessionId, entry, mode, initialMediaState, focus: 0 };
      setPreviews(current => {
        if (!window.portsideDesktop) return [target];
        if (!current.some(item => item.id === id)) return [...current, target];
        return current.map(item => item.id === id ? { ...item, focus: item.focus + 1 } : item);
      });
    },
    [preferences, handleDownload]
  );

  // Keep lightweight Quick Look synced with the focused item as user navigates with arrows/clicks
  useEffect(() => {
    if (!quickLookTarget) return;
    if (focusedSelectedPaths.length === 0) return;
    const paneEntries =
      focusedPane === 'secondary' && splitEnabled
        ? secondaryEntriesRef.current
        : primaryEntriesRef.current;
    const focusPath =
      (focusedPane === 'secondary' && splitEnabled
        ? secondaryFocusRef.current
        : primaryFocusRef.current) || focusedSelectedPaths[focusedSelectedPaths.length - 1];
    const nextEntry = paneEntries.find((item) => item.path === focusPath);
    if (
      nextEntry &&
      (nextEntry.path !== quickLookTarget.entry.path ||
        focusedTab.sessionId !== quickLookTarget.sessionId)
    ) {
      setQuickLookTarget({ sessionId: focusedTab.sessionId, entry: nextEntry });
    }
  }, [focusedSelectedPaths, focusedPane, splitEnabled, focusedTab.sessionId, quickLookTarget]);

  // Listen for Electron native macOS trackpad swipe gestures & mouse Back/Forward buttons
  useEffect(() => {
    const unsub = window.portsideDesktop?.onSwipeGesture?.((dir) => {
      if (dir === 'left') goHistory(focusedPane, -1);
      else if (dir === 'right') goHistory(focusedPane, 1);
    });
    return () => {
      unsub?.();
    };
  }, [focusedPane, goHistory]);

  const handleOpenInTerminal = useCallback(
    async (sessionId: string, targetPath: string) => {
      try {
        const res = await api.openInTerminal({ sessionId, path: targetPath });
        if (res.willPromptPassword) {
          notify(
            t('toast.terminalOpenedPasswordHint', {
              terminal: res.terminalName,
            })
          );
        } else {
          notify(
            t('toast.terminalOpened', {
              terminal: res.terminalName,
              path: res.targetPath,
            })
          );
        }
      } catch (err) {
        notify(
          err instanceof Error ? err.message : t('toast.terminalOpenFailed'),
          'error'
        );
      }
    },
    [notify, t]
  );

  // Global Finder / Dolphin Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (
        inInput ||
        connectionModal.open ||
        hostKeyChallenge ||
        previewBlocking ||
        propertiesTarget ||
        namePrompt ||
        writeAuthDialog ||
        safetyStatusOpen ||
        settingsModal.open
      ) {
        return;
      }

      const paneEntries =
        focusedPane === 'secondary' && splitEnabled
          ? secondaryEntriesRef.current
          : primaryEntriesRef.current;
      const anchorRef =
        focusedPane === 'secondary' && splitEnabled ? secondaryAnchorRef : primaryAnchorRef;
      const focusRef =
        focusedPane === 'secondary' && splitEnabled ? secondaryFocusRef : primaryFocusRef;
      const setSel =
        focusedPane === 'secondary' && splitEnabled ? setSelectedSecondary : setSelectedPrimary;
      const verticalMove = (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
        !e.altKey && !e.metaKey && !e.ctrlKey && paneEntries.length > 0;
      const selectedPaths = verticalMove ? null : new Set(focusedSelectedPaths);
      const selectedEntries = selectedPaths ? paneEntries.filter((item) => selectedPaths.has(item.path)) : [];

      // Escape dismisses lightweight Quick Look
      if (e.key === 'Escape' && quickLookTarget) {
        e.preventDefault();
        setQuickLookTarget(null);
        return;
      }

      // macOS Finder convention: Cmd+ArrowUp goes to parent folder, Cmd+ArrowDown opens selected item
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        navigatePane(focusedPane, getParentPath(focusedTab.path));
        return;
      }
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'ArrowDown' && selectedEntries.length === 1) {
        e.preventDefault();
        const targetEntry = selectedEntries[0];
        if (targetEntry.kind === 'directory' || (targetEntry.kind === 'symlink' && targetEntry.symlinkIsDir)) {
          navigatePane(focusedPane, targetEntry.path);
        } else {
          openFileEntry(focusedTab.sessionId, targetEntry);
        }
        return;
      }

      // ArrowUp / ArrowDown / ArrowLeft / ArrowRight navigation with stable Anchor + Focus Shift-selection
      if (
        (e.key === 'ArrowDown' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight') &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        const isGrid = focusedTab.viewMode === 'grid';

        // In List view (without Shift), ArrowLeft goes to parent directory & ArrowRight opens selected folder
        if (!isGrid && !e.shiftKey && e.key === 'ArrowLeft') {
          e.preventDefault();
          const parent = getParentPath(focusedTab.path);
          if (parent !== focusedTab.path) {
            navigatePane(focusedPane, parent);
          }
          return;
        }
        if (!isGrid && !e.shiftKey && e.key === 'ArrowRight') {
          if (
            selectedEntries.length === 1 &&
            (selectedEntries[0].kind === 'directory' ||
              (selectedEntries[0].kind === 'symlink' && selectedEntries[0].symlinkIsDir))
          ) {
            e.preventDefault();
            navigatePane(focusedPane, selectedEntries[0].path);
            return;
          }
        }

        if (paneEntries.length > 0) {
          e.preventDefault();
          const curFocusPath =
            focusRef.current ||
            focusedSelectedPaths[focusedSelectedPaths.length - 1] ||
            null;
          const curIdx = curFocusPath
            ? paneEntries.findIndex((item) => item.path === curFocusPath)
            : -1;

          let step = 1;
          if (isGrid && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            const pane = document.querySelector<HTMLElement>(`[data-file-pane="${focusedPane}"]`);
            step = Number(pane?.dataset.columns) || 1;
          }

          let nextIdx = curIdx;
          if (e.key === 'ArrowDown') {
            nextIdx = curIdx < 0 ? 0 : Math.min(paneEntries.length - 1, curIdx + step);
          } else if (e.key === 'ArrowUp') {
            nextIdx = curIdx < 0 ? paneEntries.length - 1 : Math.max(0, curIdx - step);
          } else if (e.key === 'ArrowRight') {
            nextIdx = curIdx < 0 ? 0 : Math.min(paneEntries.length - 1, curIdx + 1);
          } else if (e.key === 'ArrowLeft') {
            nextIdx = curIdx < 0 ? paneEntries.length - 1 : Math.max(0, curIdx - 1);
          }

          const nextPath = paneEntries[nextIdx].path;
          if (e.shiftKey) {
            const anchorPath =
              anchorRef.current ||
              (curIdx >= 0 ? paneEntries[curIdx].path : nextPath);
            anchorRef.current = anchorPath;
            focusRef.current = nextPath;
            const anchorIdx = paneEntries.findIndex((item) => item.path === anchorPath);
            if (anchorIdx >= 0) {
              const start = Math.min(anchorIdx, nextIdx);
              const end = Math.max(anchorIdx, nextIdx);
              setSel(paneEntries.slice(start, end + 1).map((item) => item.path));
            } else {
              anchorRef.current = nextPath;
              setSel([nextPath]);
            }
          } else {
            anchorRef.current = nextPath;
            focusRef.current = nextPath;
            setSel([nextPath]);
          }
          return;
        }
      }

      if (e.key === 'Enter' && selectedEntries.length === 1) {
        e.preventDefault();
        const targetEntry = selectedEntries[0];
        if (targetEntry.kind === 'directory' || (targetEntry.kind === 'symlink' && targetEntry.symlinkIsDir)) {
          navigatePane(focusedPane, targetEntry.path);
        } else {
          openFileEntry(focusedTab.sessionId, targetEntry);
        }
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.openSettings)) {
        e.preventDefault();
        openSettings('general');
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.openInTerminal)) {
        e.preventDefault();
        const selectedDir =
          selectedEntries.length === 1 &&
          (selectedEntries[0].kind === 'directory' ||
            (selectedEntries[0].kind === 'symlink' && selectedEntries[0].symlinkIsDir))
            ? selectedEntries[0].path
            : focusedTab.path;
        void handleOpenInTerminal(focusedTab.sessionId, selectedDir);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.toggleSplit)) {
        e.preventDefault();
        setSplitEnabled((prev) => {
          const next = !prev;
          if (next) {
            setSecondaryTab(
              makeTab('local', systemInfo?.homedir || '/', {
                viewMode: preferences.defaultViewMode,
                showHidden: preferences.defaultShowHidden,
              })
            );
          } else {
            setFocusedPane('primary');
          }
          return next;
        });
        return;
      }

      if (
        matchesShortcut(e, effectiveShortcuts.refresh) ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r')
      ) {
        e.preventDefault();
        setRefreshTick((tick) => tick + 1);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.rename) && selectedEntries.length === 1) {
        e.preventDefault();
        setRenameSignal((s) => s + 1);
        return;
      }

      // Spacebar -> Lightweight non-blocking macOS-style Quick Look toggle (distinct from double-click Open)
      if (matchesShortcut(e, effectiveShortcuts.quickLook)) {
        if (quickLookTarget) {
          e.preventDefault();
          setQuickLookTarget(null);
          return;
        }
        if (selectedEntries.length >= 1) {
          e.preventDefault();
          const focusPath = focusRef.current || selectedEntries[0].path;
          const targetEntry =
            selectedEntries.find((item) => item.path === focusPath) || selectedEntries[0];
          // Desktop media needs a persistent player independent of selection changes.
          if (window.portsideDesktop && targetEntry.kind !== 'directory' &&
              resolveEffectiveOpenMode(targetEntry, preferences) === 'media') {
            openFileEntry(focusedTab.sessionId, targetEntry, 'media');
          } else {
            setQuickLookTarget({ sessionId: focusedTab.sessionId, entry: targetEntry });
          }
          return;
        }
      }

      if (matchesShortcut(e, effectiveShortcuts.selectAll)) {
        e.preventDefault();
        const all = paneEntries.map((item) => item.path);
        if (focusedPane === 'secondary' && splitEnabled) setSelectedSecondary(all);
        else setSelectedPrimary(all);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.focusPath)) {
        e.preventDefault();
        setFocusPathSignal((s) => s + 1);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.focusSearch)) {
        e.preventDefault();
        setFocusSearchSignal((s) => s + 1);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.newFolder)) {
        e.preventDefault();
        setNamePrompt({
          kind: 'folder',
          sessionId: focusedTab.sessionId,
          parentPath: focusedTab.path,
        });
        return;
      }

      if (
        matchesShortcut(e, effectiveShortcuts.toggleHidden) ||
        (e.altKey && e.key === '.')
      ) {
        e.preventDefault();
        if (focusedPane === 'secondary' && splitEnabled) {
          updateSecondaryTab({ showHidden: !secondaryTab.showHidden });
        } else {
          updatePrimaryTab({ showHidden: !activePrimaryTab.showHidden });
        }
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.newTab)) {
        e.preventDefault();
        const nt = makeTab(activePrimaryTab.sessionId, activePrimaryTab.path, {
          viewMode: preferences.defaultViewMode,
          showHidden: preferences.defaultShowHidden,
        });
        setTabs((prev) => [...prev, nt]);
        setActiveTabId(nt.id);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.closeTab) && tabs.length > 1) {
        e.preventDefault();
        const idx = tabs.findIndex((t) => t.id === activePrimaryTab.id);
        const remaining = tabs.filter((t) => t.id !== activePrimaryTab.id);
        setTabs(remaining);
        setActiveTabId(remaining[Math.max(0, idx - 1)].id);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.properties) && selectedEntries.length === 1) {
        e.preventDefault();
        setPropertiesTarget({
          sessionId: focusedTab.sessionId,
          entries: selectedEntries,
          initialTab: 'info',
        });
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.copy) && selectedEntries.length > 0) {
        e.preventDefault();
        setClipboard({
          mode: 'copy',
          sessionId: focusedTab.sessionId,
          paths: selectedEntries.map((item) => item.path),
        });
        navigator.clipboard
          ?.writeText(selectedEntries.map((item) => item.path).join('\n'))
          .catch(() => {});
        notify(t('toast.copiedItems', { count: selectedEntries.length }));
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.cut) && selectedEntries.length > 0) {
        e.preventDefault();
        setClipboard({
          mode: 'cut',
          sessionId: focusedTab.sessionId,
          paths: selectedEntries.map((item) => item.path),
        });
        notify(t('toast.cutItems', { count: selectedEntries.length }));
        return;
      }

      if (
        (matchesShortcut(e, effectiveShortcuts.delete) ||
          (e.metaKey && e.key === 'Backspace')) &&
        selectedEntries.length > 0
      ) {
        e.preventDefault();
        void handleDeleteEntries(focusedTab.sessionId, selectedEntries);
        return;
      }

      if (matchesShortcut(e, effectiveShortcuts.goBack)) {
        e.preventDefault();
        goHistory(focusedPane, -1);
      } else if (matchesShortcut(e, effectiveShortcuts.goForward)) {
        e.preventDefault();
        goHistory(focusedPane, 1);
      } else if (matchesShortcut(e, effectiveShortcuts.goUp)) {
        e.preventDefault();
        navigatePane(focusedPane, getParentPath(focusedTab.path));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    focusedPane,
    splitEnabled,
    focusedTab,
    focusedSelectedPaths,
    activePrimaryTab,
    secondaryTab,
    tabs,
    systemInfo?.homedir,
    preferences.defaultViewMode,
    preferences.defaultShowHidden,
    effectiveShortcuts,
    connectionModal.open,
    hostKeyChallenge,
    previewBlocking,
    quickLookTarget,
    propertiesTarget,
    namePrompt,
    writeAuthDialog,
    safetyStatusOpen,
    settingsModal.open,
    openSettings,
    updatePrimaryTab,
    updateSecondaryTab,
    goHistory,
    navigatePane,
    openFileEntry,
    handleOpenInTerminal,
    handleDeleteEntries,
    notify,
    t,
  ]);

  const handleSavePreferences = useCallback(
    async (nextPrefs: FileOpenPreferences) => {
      const saved = await api.savePreferences({ ...nextPrefs, locale: nextPrefs.locale ?? locale });
      setPreferences(saved);
      if (saved.locale) setLocale(saved.locale);
      notify(translator(saved.locale ?? locale)('toast.prefsSaved'));
    },
    [notify, locale, setLocale]
  );

  const handleSetDefaultModeForExt = useCallback(
    async (ext: string, mode: OpenMode) => {
      const cleanExt = ext.replace(/^\./, '').toLowerCase();
      if (!cleanExt) return;
      const next: FileOpenPreferences = {
        ...preferences,
        extensionMap: { ...preferences.extensionMap, [cleanExt]: mode },
      };
      try {
        const saved = await api.savePreferences(next);
        setPreferences(saved);
        notify(t('toast.defaultExtSet', { ext: cleanExt }));
      } catch (err) {
        notify(err instanceof Error ? err.message : t('toast.defaultExtFailed'), 'error');
      }
    },
    [preferences, notify, t]
  );

  const handleCopyEntries = (sessionId: string, entries: FileEntry[]) => {
    setClipboard({ mode: 'copy', sessionId, paths: entries.map((e) => e.path) });
    navigator.clipboard?.writeText(entries.map((e) => e.path).join('\n')).catch(() => {});
    notify(t('toast.copiedItems', { count: entries.length }));
  };

  const handleCutEntries = (sessionId: string, entries: FileEntry[]) => {
    setClipboard({ mode: 'cut', sessionId, paths: entries.map((e) => e.path) });
    notify(t('toast.cutItems', { count: entries.length }));
  };

  const handleResolveConflict = async (id: string, action: ConflictAction, applyToAll: boolean) => {
    try {
      await api.resolveConflict(id, action, applyToAll);
    } catch (err) {
      notify(err instanceof Error ? err.message : t('toast.conflictFailed'), 'error');
    }
  };

  return (
    <div className="h-screen w-screen flex bg-[#F6F7F9] dark:bg-[#101216] text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* Left Desktop Sidebar */}
      <Sidebar
        systemInfo={systemInfo}
        sessions={sessions}
        savedConnections={savedConnections}
        sshConfigConnections={sshConfigConnections}
        sandboxStatus={sandboxStatus}
        activeSessionId={focusedTab.sessionId}
        activePath={focusedTab.path}
        connectingId={connectingId}
        sandboxBusy={sandboxBusy}
        showSandboxServer={showSandboxServer}
        onSelectLocalPath={(p) => {
          void api
            .listDirectory('local', p)
            .then((res) => navigatePane(focusedPane, res.path || p, 'local'))
            .catch((err) => {
              notify(err instanceof Error ? err.message : t('filePane.dirNotFoundRejected', { path: p }), 'error');
            });
        }}
        onSelectActiveSession={(sess) => navigatePane(focusedPane, sess.homeDir, sess.sessionId)}
        onReconnectSession={reconnectTab}
        onDisconnectSession={(id) => void handleDisconnectSession(id)}
        onConnectProfile={(profile) => void handleConnectProfile(profile)}
        onImport={async file => {
          try {
            if (file.size > 1024 * 1024) throw new Error();
            const saved = await api.importProfiles(JSON.parse(await file.text()));
            setSavedConnections(saved);
            notify(t('sidebar.imported', { count: saved.length - savedConnections.length }));
          } catch {
            notify(t('sidebar.importError'), 'error');
          }
        }}
        onNewConnection={() =>
          setConnectionModal({ open: true, profile: null, busy: false, error: null })
        }
        onEditConnection={(profile) =>
          setConnectionModal({ open: true, profile, busy: false, error: null })
        }
        onDeleteConnection={async (profile) => {
          try {
            await api.deleteConnection(profile.id);
            const conns = await api.listConnections();
            setSavedConnections(conns.saved);
            notify(t('toast.connDeleted', { name: profile.name }));
          } catch (err) {
            notify(err instanceof Error ? err.message : t('toast.connDeleteFailed'), 'error');
          }
        }}
        onRefreshConnections={async () => {
          const conns = await api.listConnections();
          setSavedConnections(conns.saved);
          setSshConfigConnections(conns.sshConfig);
          notify(t('toast.reloadedConfigs'));
        }}
        onStartAndConnectSandbox={() => void handleStartAndConnectSandbox()}
        onStopSandbox={() => void handleStopSandbox()}
      />

      {/* Right Workspace Column */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <TabBar
          tabs={tabs}
          activeTabId={activePrimaryTab.id}
          sessionsMap={sessionsMap}
          splitEnabled={splitEnabled}
          safetyStatus={safetyStatus}
          onSelectTab={(id) => {
            setActiveTabId(id);
            setSelectedPrimary([]);
            setFocusedPane('primary');
          }}
          onCloseTab={(id) => {
            if (tabs.length <= 1) return;
            const idx = tabs.findIndex((t) => t.id === id);
            const remaining = tabs.filter((t) => t.id !== id);
            setTabs(remaining);
            if (activePrimaryTab.id === id) {
              setActiveTabId(remaining[Math.max(0, idx - 1)].id);
              setSelectedPrimary([]);
            }
          }}
          onNewTab={() => {
            const nt = makeTab(activePrimaryTab.sessionId, activePrimaryTab.path, {
              viewMode: preferences.defaultViewMode,
              showHidden: preferences.defaultShowHidden,
            });
            setTabs((prev) => [...prev, nt]);
            setActiveTabId(nt.id);
            setSelectedPrimary([]);
            setFocusedPane('primary');
          }}
          onToggleSplit={() => {
            setSplitEnabled((prev) => {
              const next = !prev;
              if (next) {
                setSecondaryTab(
                  makeTab('local', systemInfo?.homedir || '/', {
                    viewMode: preferences.defaultViewMode,
                    showHidden: preferences.defaultShowHidden,
                  })
                );
              } else {
                setFocusedPane('primary');
              }
              return next;
            });
          }}
          onOpenSettings={() => openSettings('general')}
          onOpenSafetyStatus={() => setSafetyStatusOpen(true)}
          onReconnectSession={reconnectTab}
        />

        <FileTools source={focusedTab}
          target={splitEnabled ? (focusedPane === 'secondary' ? activePrimaryTab : secondaryTab) : undefined}
          reverse={splitEnabled && focusedPane === 'secondary'}
          selected={focusedSelectedPaths}
          visibleEntries={() => focusedPane === 'secondary' && splitEnabled ? secondaryEntriesRef.current : primaryEntriesRef.current}
          peerSelection={focusedPane === 'secondary' ? selectedPrimary : selectedSecondary}
          linked={linked} toggleLink={() => setLinked(value => !value)}
          highlight={setDifferences} authorize={requestWriteAuthorization} notify={notify}
          refresh={() => {
            setSelectedPrimary([]);
            setSelectedSecondary([]);
            setRefreshTick(tick => tick + 1);
            void refreshSafetyStatus();
          }} />
        {/* Single or Split Dual-Pane File Viewport */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <FilePane differences={differences}
            paneId="primary"
            isFocused={focusedPane === 'primary'}
            tab={activePrimaryTab}
            session={sessionsMap.get(activePrimaryTab.sessionId)}
            refreshTick={refreshTick}
            selectedPaths={selectedPrimary}
            cutPaths={
              clipboard?.mode === 'cut' && clipboard.sessionId === activePrimaryTab.sessionId
                ? clipboard.paths
                : []
            }
            hasClipboard={Boolean(clipboard && clipboard.paths.length > 0)}
            foldersFirst={preferences.foldersFirst ?? defaultPreferences.foldersFirst}
            rowDensity={rowDensity}
            springLoadedDelayMs={springLoadedDelayMs}
            shortcuts={effectiveShortcuts}
            focusPathSignal={focusedPane === 'primary' ? focusPathSignal : 0}
            focusSearchSignal={focusedPane === 'primary' ? focusSearchSignal : 0}
            renameSignal={focusedPane === 'primary' ? renameSignal : 0}
            typeAheadEnabled={
              !connectionModal.open &&
              !hostKeyChallenge &&
              !previewBlocking &&
              !propertiesTarget &&
              !namePrompt &&
              !writeAuthDialog &&
              !safetyStatusOpen &&
              !settingsModal.open
            }
            selectionAnchorRef={primaryAnchorRef}
            selectionFocusRef={primaryFocusRef}
            onFocusPane={() => setFocusedPane('primary')}
            onUpdateTab={updatePrimaryTab}
            onNavigate={(p) => navigatePane('primary', p)}
            onGoBack={() => goHistory('primary', -1)}
            onGoForward={() => goHistory('primary', 1)}
            onGoUp={() => navigatePane('primary', getParentPath(activePrimaryTab.path))}
            onSelectPaths={setSelectedPrimary}
            onOpenPreview={(entry, mode) => openFileEntry(activePrimaryTab.sessionId, entry, mode)}
            onOpenSettings={() => openSettings('open-with')}
            onOpenProperties={(entry) =>
              setPropertiesTarget({
                sessionId: activePrimaryTab.sessionId,
                entries: [entry],
                initialTab: 'info',
              })
            }
            onOpenChmod={(entries) =>
              setPropertiesTarget({
                sessionId: activePrimaryTab.sessionId,
                entries,
                initialTab: 'chmod',
              })
            }
            onCopy={(entries) => handleCopyEntries(activePrimaryTab.sessionId, entries)}
            onCut={(entries) => handleCutEntries(activePrimaryTab.sessionId, entries)}
            onPaste={() => void handlePasteIntoPane('primary')}
            onDelete={(entries) => void handleDeleteEntries(activePrimaryTab.sessionId, entries)}
            onNewFolder={() =>
              setNamePrompt({
                kind: 'folder',
                sessionId: activePrimaryTab.sessionId,
                parentPath: activePrimaryTab.path,
              })
            }
            onNewFile={() =>
              setNamePrompt({
                kind: 'file',
                sessionId: activePrimaryTab.sessionId,
                parentPath: activePrimaryTab.path,
              })
            }
            onOpenInTerminal={(targetPath) =>
              void handleOpenInTerminal(activePrimaryTab.sessionId, targetPath)
            }
            onInternalDrop={(payload: InternalDragPayload, targetDir: string, copyMode: boolean) =>
              void triggerCopyOrMove(
                payload.sourceSessionId,
                payload.sourcePaths,
                activePrimaryTab.sessionId,
                targetDir,
                copyMode ? 'copy' : 'move'
              )
            }
            onUploadFiles={(files, targetDir) =>
              void triggerUpload(activePrimaryTab.sessionId, targetDir, files)
            }
            onDownloadEntries={(entries) =>
              void handleDownload(activePrimaryTab.sessionId, entries)
            }
            onReconnectSession={reconnectTab}
            onNotify={notify}
            onEntriesChange={(list) => {
              primaryEntriesRef.current = list;
            }}
            onMutated={() => {
              setRefreshTick((t) => t + 1);
              refreshSafetyStatus();
            }}
            onRequestWriteAuth={requestWriteAuthorization}
            searchJobs={searchJobs}
            onSearchStarted={handleSearchStarted}
            onCancelSearch={handleCancelSearch}
            registerSearchMatchListener={registerSearchMatchListener}
          />

          {splitEnabled && (
            <div className="flex-1 min-w-0 h-full flex border-l border-slate-200 dark:border-slate-800">
              <FilePane differences={differences}
                paneId="secondary"
                isFocused={focusedPane === 'secondary'}
                tab={secondaryTab}
                session={sessionsMap.get(secondaryTab.sessionId)}
                refreshTick={refreshTick}
                selectedPaths={selectedSecondary}
                cutPaths={
                  clipboard?.mode === 'cut' && clipboard.sessionId === secondaryTab.sessionId
                    ? clipboard.paths
                    : []
                }
                hasClipboard={Boolean(clipboard && clipboard.paths.length > 0)}
                foldersFirst={preferences.foldersFirst ?? defaultPreferences.foldersFirst}
                rowDensity={rowDensity}
                springLoadedDelayMs={springLoadedDelayMs}
                shortcuts={effectiveShortcuts}
                focusPathSignal={focusedPane === 'secondary' ? focusPathSignal : 0}
                focusSearchSignal={focusedPane === 'secondary' ? focusSearchSignal : 0}
                renameSignal={focusedPane === 'secondary' ? renameSignal : 0}
                typeAheadEnabled={
                  !connectionModal.open &&
                  !hostKeyChallenge &&
                  !previewBlocking &&
                  !propertiesTarget &&
                  !namePrompt &&
                  !writeAuthDialog &&
                  !safetyStatusOpen &&
                  !settingsModal.open
                }
                selectionAnchorRef={secondaryAnchorRef}
                selectionFocusRef={secondaryFocusRef}
                onFocusPane={() => setFocusedPane('secondary')}
                onUpdateTab={updateSecondaryTab}
                onNavigate={(p) => navigatePane('secondary', p)}
                onGoBack={() => goHistory('secondary', -1)}
                onGoForward={() => goHistory('secondary', 1)}
                onGoUp={() => navigatePane('secondary', getParentPath(secondaryTab.path))}
                onSelectPaths={setSelectedSecondary}
                onOpenPreview={(entry, mode) => openFileEntry(secondaryTab.sessionId, entry, mode)}
                onOpenSettings={() => openSettings('open-with')}
                onOpenProperties={(entry) =>
                  setPropertiesTarget({
                    sessionId: secondaryTab.sessionId,
                    entries: [entry],
                    initialTab: 'info',
                  })
                }
                onOpenChmod={(entries) =>
                  setPropertiesTarget({
                    sessionId: secondaryTab.sessionId,
                    entries,
                    initialTab: 'chmod',
                  })
                }
                onCopy={(entries) => handleCopyEntries(secondaryTab.sessionId, entries)}
                onCut={(entries) => handleCutEntries(secondaryTab.sessionId, entries)}
                onPaste={() => void handlePasteIntoPane('secondary')}
                onDelete={(entries) => void handleDeleteEntries(secondaryTab.sessionId, entries)}
                onNewFolder={() =>
                  setNamePrompt({
                    kind: 'folder',
                    sessionId: secondaryTab.sessionId,
                    parentPath: secondaryTab.path,
                  })
                }
                onNewFile={() =>
                  setNamePrompt({
                    kind: 'file',
                    sessionId: secondaryTab.sessionId,
                    parentPath: secondaryTab.path,
                  })
                }
                onOpenInTerminal={(targetPath) =>
                  void handleOpenInTerminal(secondaryTab.sessionId, targetPath)
                }
                onInternalDrop={(payload: InternalDragPayload, targetDir: string, copyMode: boolean) =>
                  void triggerCopyOrMove(
                    payload.sourceSessionId,
                    payload.sourcePaths,
                    secondaryTab.sessionId,
                    targetDir,
                    copyMode ? 'copy' : 'move'
                  )
                }
                onUploadFiles={(files, targetDir) =>
                  void triggerUpload(secondaryTab.sessionId, targetDir, files)
                }
                onDownloadEntries={(entries) =>
                  void handleDownload(secondaryTab.sessionId, entries)
                }
                onReconnectSession={reconnectTab}
                onNotify={notify}
                onEntriesChange={(list) => {
                  secondaryEntriesRef.current = list;
                }}
                onMutated={() => {
                  setRefreshTick((t) => t + 1);
                  refreshSafetyStatus();
                }}
                onRequestWriteAuth={requestWriteAuthorization}
                searchJobs={searchJobs}
                onSearchStarted={handleSearchStarted}
                onCancelSearch={handleCancelSearch}
                registerSearchMatchListener={registerSearchMatchListener}
              />
            </div>
          )}
        </div>

        {/* Unified Activity Queue Drawer (Transfers + Searches) */}
        <TransferDrawer
          jobs={transfers}
          searchJobs={searchJobs}
          expanded={transfersExpanded}
          onToggleExpand={() => setTransfersExpanded((e) => !e)}
          onCancel={(id) => void api.cancelTransfer(id)}
          onPause={(id, paused) => void api.setTransferPaused(id, paused).catch(err => notify(err.message, 'error'))}
          onRetry={(id) => void handleRetryTransfer(id)}
          onCancelSearch={handleCancelSearch}
          onClearCompleted={handleClearCompletedActivities}
          onResolveConflict={(id, action, applyToAll) =>
            void handleResolveConflict(id, action, applyToAll)
          }
        />
      </div>

      {/* Modals */}
      {connectionModal.open && (
        <NativeWindow
          kind="connection"
          title={connectionModal.profile?.source === 'saved' ? t('connectionModal.editTitle') : t('connectionModal.newTitle')}
        >
          <ConnectionModal
            initialProfile={connectionModal.profile}
            availableKeys={systemInfo?.sshKeys || []}
            sshAgentAvailable={Boolean(systemInfo?.sshAgentAvailable)}
            busy={connectionModal.busy}
            error={connectionModal.error}
            onClose={() =>
              setConnectionModal({ open: false, profile: null, busy: false, error: null })
            }
            onSaveOnly={async (payload) => {
              try {
                const saved = await api.saveConnection(payload);
                const conns = await api.listConnections();
                setSavedConnections(conns.saved);
                setConnectionModal({ open: false, profile: null, busy: false, error: null });
                notify(t('toast.connSaved', { name: saved.name }));
              } catch (err) {
                setConnectionModal((prev) => ({
                  ...prev,
                  error: err instanceof Error ? err.message : t('toast.fileSaveFailed'),
                }));
              }
            }}
            onSaveAndConnect={(payload) => void handleConnectPayload(payload, true)}
          />
        </NativeWindow>
      )}

      {hostKeyChallenge && (
        <NativeWindow
          kind="hostKey"
          title={hostKeyChallenge.challenge.status === 'mismatch' ? t('hostKeyModal.mismatchTitle') : t('hostKeyModal.unknownTitle')}
          onDismiss={() => { if (!hostKeyChallenge.busy) void handleResolveHostKey(false, false, false); }}
        >
          <HostKeyModal
            challenge={hostKeyChallenge.challenge}
            busy={hostKeyChallenge.busy}
            onResolve={(accept, save, replace) => void handleResolveHostKey(accept, save, replace)}
          />
        </NativeWindow>
      )}

      {quickLookTarget && !previewBlocking && (
        <NativeWindow
          kind="quickLook"
          title={quickLookTarget.entry.name}
        >
          <QuickLookPanel
            sessionId={quickLookTarget.sessionId}
            entry={quickLookTarget.entry}
            mediaVolume={preferences.mediaVolume}
            onClose={() => setQuickLookTarget(null)}
            onOpenFull={(entry) => openFileEntry(quickLookTarget.sessionId, entry)}
            onMinimizeMediaToBackground={window.portsideDesktop ? undefined : setBackgroundMedia}
          />
        </NativeWindow>
      )}

      {backgroundMedia && (
        <BackgroundMediaDock
          media={backgroundMedia}
          onRestore={(snapshot) => {
            setBackgroundMedia(null);
            openFileEntry(snapshot.sessionId, snapshot.entry, 'media', {
              currentTime: snapshot.currentTime,
              playing: snapshot.playing,
              playbackRate: snapshot.playbackRate,
              volume: snapshot.volume,
              muted: snapshot.muted,
              loop: snapshot.loop,
              metadata: snapshot.metadata,
            });
          }}
          onClose={() => setBackgroundMedia(null)}
        />
      )}

      {previews.map(previewTarget => (
        <NativeWindow
          kind="preview"
          title={previewTarget.entry.name}
          key={previewTarget.id}
          focusRequest={previewTarget.focus}
        >
          <PreviewModal
            sessionId={previewTarget.sessionId}
            entry={previewTarget.entry}
            initialMode={previewTarget.mode}
            darkMode={darkMode}
            preferences={preferences}
            initialMediaState={previewTarget.initialMediaState}
            onMinimizeToBackground={window.portsideDesktop ? undefined : setBackgroundMedia}
            onClose={() => setPreviews(current => current.filter(item => item.id !== previewTarget.id))}
            onSaved={() => {
              setRefreshTick((tick) => tick + 1);
              refreshSafetyStatus();
            }}
            onDownload={(entry) => void handleDownload(previewTarget.sessionId, [entry])}
            onSetDefaultMode={(ext, mode) => void handleSetDefaultModeForExt(ext, mode)}
            onOpenSettings={() => openSettings('open-with')}
            onNotify={notify}
            onRequestWriteAuth={requestWriteAuthorization}
          />
        </NativeWindow>
      ))}

      {settingsModal.open && SettingsModal && (
        <NativeWindow
          kind="settings"
          title={t('settingsModal.title')}
        >
          <SettingsModal
            onMounted={() => recordDuration('settingsMount', performance.now() - settingsModal.started)}
            preferences={preferences}
            initialSection={settingsModal.initialSection}
            onClose={() => {
              setThemePreview(null);
              setSettingsModal((prev) => ({ ...prev, open: false }));
            }}
            onPreviewTheme={(nextTheme) => setThemePreview(nextTheme)}
            onSavePreferences={handleSavePreferences}
            onOpenSafetyStatus={() => setSafetyStatusOpen(true)}
          />
        </NativeWindow>
      )}

      {propertiesTarget && (
        <NativeWindow
          kind="properties"
          title={propertiesTarget.entries.length === 1 ? propertiesTarget.entries[0].name : t('propertiesModal.batchTitle', { count: propertiesTarget.entries.length })}
        >
          <PropertiesModal
            sessionId={propertiesTarget.sessionId}
            entries={propertiesTarget.entries}
            initialTab={propertiesTarget.initialTab}
            onClose={() => setPropertiesTarget(null)}
            onUpdated={() => {
              setRefreshTick((tick) => tick + 1);
              refreshSafetyStatus();
            }}
            onNotify={notify}
            onRequestWriteAuth={requestWriteAuthorization}
          />
        </NativeWindow>
      )}

      {namePrompt && (
        <NativeWindow
          kind="name"
          title={namePrompt.kind === 'folder' ? t('dialogs.newFolderTitle') : t('dialogs.newFileTitle')}
        >
          <NamePromptModal
            title={namePrompt.kind === 'folder' ? t('dialogs.newFolderTitle') : t('dialogs.newFileTitle')}
            placeholder={
              namePrompt.kind === 'folder'
                ? t('dialogs.newFolderPlaceholder')
                : t('dialogs.newFilePlaceholder')
            }
            confirmLabel={t('common.create')}
            onCancel={() => setNamePrompt(null)}
            onSubmit={(name) => void handleCreateNameSubmit(name)}
          />
        </NativeWindow>
      )}

      {safetyStatusOpen && (
        <NativeWindow
          kind="safety"
          title={t('safety.statusTitle')}
        >
          <SafetyStatusModal
            status={safetyStatus}
            onRefresh={refreshSafetyStatus}
            onRevokeAll={handleRevokeAllSafetyGrants}
            onClose={() => setSafetyStatusOpen(false)}
          />
        </NativeWindow>
      )}

      {writeAuthDialog && (
        <NativeWindow
          kind="authorization"
          title={writeAuthDialog.request.operation === 'delete' ? t('safety.modalTitleDelete') : t('safety.modalTitleWrite')}
        >
          <WriteAuthModal
            request={writeAuthDialog.request}
            onAuthorized={(token) => {
              const resolver = writeAuthDialog.resolve;
              setWriteAuthDialog(null);
              refreshSafetyStatus();
              resolver(token);
            }}
            onCancel={() => {
              const resolver = writeAuthDialog.resolve;
              setWriteAuthDialog(null);
              refreshSafetyStatus();
              resolver(null);
            }}
          />
        </NativeWindow>
      )}

      {/* Subtle Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-12 right-4 z-50 flex flex-col gap-1.5 pointer-events-none">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium shadow-lg border ${
                toast.tone === 'error'
                  ? 'bg-red-600 text-white border-red-700'
                  : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-800 dark:border-slate-200'
              }`}
            >
              {toast.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
