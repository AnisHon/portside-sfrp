import {
  Download, Upload, Star,
  ChevronDown,
  ChevronRight,
  Edit3,
  Folder,
  HardDrive,
  Home,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  Square,
  Trash2,
  Unplug,
  WifiOff,
} from 'lucide-react';
import { exportProfiles } from '../../shared/profiles';
import { useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import type { ConnectionProfile, SandboxStatus, SessionInfo, SystemInfo } from '../../shared/types';

interface SidebarProps {
  systemInfo: SystemInfo | null;
  sessions: SessionInfo[];
  savedConnections: ConnectionProfile[];
  sshConfigConnections: ConnectionProfile[];
  sandboxStatus: SandboxStatus | null;
  activeSessionId: string;
  activePath: string;
  connectingId: string | null;
  sandboxBusy: boolean;
  showSandboxServer: boolean;
  onSelectLocalPath: (path: string) => void;
  onSelectActiveSession: (session: SessionInfo) => void;
  onReconnectSession: (sessionId: string) => void;
  onDisconnectSession: (sessionId: string) => void;
  onConnectProfile: (profile: ConnectionProfile) => void;
  onImport: (file: File) => void;
  onNewConnection: () => void;
  onEditConnection: (profile: ConnectionProfile) => void;
  onDeleteConnection: (profile: ConnectionProfile) => void;
  onRefreshConnections: () => void;
  onStartAndConnectSandbox: () => void;
  onStopSandbox: () => void;
}

export function Sidebar({
  systemInfo,
  sessions,
  savedConnections,
  sshConfigConnections,
  sandboxStatus,
  activeSessionId,
  activePath,
  connectingId,
  sandboxBusy,
  showSandboxServer,
  onSelectLocalPath,
  onSelectActiveSession,
  onReconnectSession,
  onDisconnectSession,
  onConnectProfile,
  onImport,
  onNewConnection,
  onEditConnection,
  onDeleteConnection,
  onRefreshConnections,
  onStartAndConnectSandbox,
  onStopSandbox,
}: SidebarProps) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const sorted = useMemo(() => [...savedConnections].sort((a, b) =>
    Number(!!b.favorite) - Number(!!a.favorite) || (a.group ?? '').localeCompare(b.group ?? '') ||
    a.name.localeCompare(b.name)), [savedConnections]);
  const [openSections, setOpenSections] = useState({
    active: true,
    saved: true,
    sshConfig: true,
    local: true,
  });

  const toggle = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const remoteSessions = sessions.filter((s) => s.type === 'sftp');

  const localizeQuickPath = (loc: { label: string; path: string; key?: string }) => {
    switch (loc.key) {
      case 'home':
        return t('sidebar.quickHome');
      case 'desktop':
        return t('sidebar.quickDesktop');
      case 'documents':
        return t('sidebar.quickDocuments');
      case 'downloads':
        return t('sidebar.quickDownloads');
      case 'tmp':
        return t('sidebar.quickTmp');
      case 'root':
        return t('sidebar.quickRoot');
      default:
        return loc.label;
    }
  };

  return (
    <aside className="w-[254px] shrink-0 h-full flex flex-col bg-[#F1F3F6] dark:bg-[#13161C] border-r border-slate-200 dark:border-slate-800/90 select-none overflow-hidden">
      {/* Brand + Primary Action */}
      <div className="px-3.5 h-11 flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800/80 shrink-0">
        <span className="font-display text-[14.5px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
          Portside SFTP
        </span>
        <button
          type="button"
          onClick={onNewConnection}
          title={t('sidebar.newConnectionTooltip')}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus size={13} />
          {t('sidebar.newConnection')}
        </button>
      </div>

      {/* Scrollable sidebar tree */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4">
        {/* Active Remote Sessions */}
        {remoteSessions.length > 0 && (
          <section>
            <button
              type="button"
              onClick={() => toggle('active')}
              className="w-full flex items-center gap-1.5 px-1.5 py-1 text-[11.5px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              {openSections.active ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>{t('sidebar.activeServers')}</span>
              <span className="ml-auto text-[11px] font-mono tabular-nums text-slate-400">
                {remoteSessions.length}
              </span>
            </button>
            {openSections.active && (
              <div className="mt-1 space-y-0.5">
                {remoteSessions.map((sess) => {
                  const isActive = activeSessionId === sess.sessionId;
                  const isDisconnected = sess.status === 'disconnected';
                  const isReconnecting = sess.status === 'reconnecting';
                  return (
                    <div
                      key={sess.sessionId}
                      className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] transition-colors ${
                        isActive
                          ? isDisconnected
                            ? 'bg-amber-600/90 text-white'
                            : 'bg-blue-600 text-white'
                          : isDisconnected
                            ? 'bg-amber-50/90 dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-800/70 text-amber-900 dark:text-amber-200 hover:bg-amber-100/80 dark:hover:bg-amber-950/45'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (isDisconnected) {
                            onReconnectSession(sess.sessionId);
                          } else {
                            onSelectActiveSession(sess);
                          }
                        }}
                        title={isDisconnected ? t('sidebar.clickToReconnect') : undefined}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                      >
                        {isReconnecting ? (
                          <Loader2
                            size={14}
                            className={isActive ? 'text-white animate-spin shrink-0' : 'text-amber-500 animate-spin shrink-0'}
                          />
                        ) : isDisconnected ? (
                          <WifiOff
                            size={14}
                            className={isActive ? 'text-white shrink-0' : 'text-amber-600 dark:text-amber-400 shrink-0'}
                          />
                        ) : (
                          <Server
                            size={14}
                            className={isActive ? 'text-white shrink-0' : 'text-emerald-600 dark:text-emerald-400 shrink-0'}
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium leading-tight">{sess.label}</span>
                            {isDisconnected && (
                              <span
                                className={`text-[10px] font-medium px-1.5 py-0.2 rounded shrink-0 ${
                                  isActive
                                    ? 'bg-white/20 text-white'
                                    : 'bg-amber-200/80 dark:bg-amber-900/70 text-amber-900 dark:text-amber-200'
                                }`}
                              >
                                {t('sidebar.disconnectedBadge')}
                              </span>
                            )}
                          </div>
                          <div
                            className={`truncate text-[11px] font-mono ${
                              isActive
                                ? isDisconnected
                                  ? 'text-amber-100'
                                  : 'text-blue-100'
                                : isDisconnected
                                  ? 'text-amber-700 dark:text-amber-300/90'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {isReconnecting
                              ? t('sidebar.reconnectingBadge')
                              : isDisconnected
                                ? t('sidebar.clickToReconnect')
                                : `${sess.username}@${sess.host}${sess.port && sess.port !== 22 ? `:${sess.port}` : ''}`}
                          </div>
                        </div>
                      </button>

                      {isDisconnected && (
                        <button
                          type="button"
                          onClick={() => onReconnectSession(sess.sessionId)}
                          title={t('sidebar.reconnectBtn')}
                          className={`p-1 rounded transition-colors cursor-pointer shrink-0 ${
                            isActive
                              ? 'hover:bg-amber-700 text-white'
                              : 'hover:bg-amber-200/80 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <RefreshCw size={12.5} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onDisconnectSession(sess.sessionId)}
                        title={isDisconnected ? t('sidebar.removeDisconnected') : t('sidebar.disconnect')}
                        className={`p-1 rounded transition-opacity cursor-pointer shrink-0 ${
                          isDisconnected
                            ? 'opacity-70 hover:opacity-100'
                            : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                        } ${
                          isActive
                            ? isDisconnected
                              ? 'hover:bg-amber-700 text-amber-100'
                              : 'hover:bg-blue-700 text-blue-100'
                            : 'hover:bg-slate-300/70 dark:hover:bg-slate-700 text-slate-500'
                        }`}
                      >
                        <Unplug size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Saved Connections */}
        <section>
          <div className="flex items-center justify-between px-1.5 py-1">
            <button
              type="button"
              onClick={() => toggle('saved')}
              className="flex items-center gap-1.5 text-[11.5px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              {openSections.saved ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>{t('sidebar.savedConnections')}</span>
            </button>
            <span className="text-[11px] font-mono tabular-nums text-slate-400">
              <input hidden ref={input} type="file" accept=".json" onChange={e => {
                const file = e.target.files?.[0];
                if (file) onImport(file);
                e.target.value = '';
              }} />
              <button title={t('sidebar.importProfiles')} className="p-1" onClick={() => input.current?.click()}><Upload size={13} /></button>
              <button title={t('sidebar.exportProfiles')} className="p-1" onClick={() => {
                const url = URL.createObjectURL(new Blob([JSON.stringify(exportProfiles(savedConnections), null, 2)], { type: 'application/json' }));
                const a = document.createElement('a');
                a.href = url;
                a.download = 'portside-connections.json';
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 30000);
              }}><Download size={13} /></button>
              {savedConnections.length}
            </span>
          </div>
          {openSections.saved && (
            <div className="mt-1 space-y-0.5">
              {savedConnections.length === 0 ? (
                <div className="px-2.5 py-2 text-[12px] text-slate-500 dark:text-slate-400">
                  {t('sidebar.noSavedConnections')}
                </div>
              ) : (
                sorted.map((conn, index) => {
                  const isBusy = connectingId === conn.id;
                  return (
                    <div
                      key={conn.id}
                      className="contents"
                    >
                    {conn.group && (conn.group !== sorted[index - 1]?.group || !!conn.favorite !== !!sorted[index - 1]?.favorite) &&
                      <div className="px-2 pt-2 text-xs font-medium text-slate-500 truncate">{conn.group}</div>}
                    <div
                      className="group flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/80 transition-colors"
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onConnectProfile(conn)}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer disabled:opacity-60"
                      >
                        {conn.favorite ? <Star size={14} className="text-amber-500 fill-current shrink-0" /> :
                          <Server size={14} className="text-slate-500 dark:text-slate-400 shrink-0" />}
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium leading-tight">
                            {conn.name}
                            {isBusy ? ` · ${t('sidebar.connecting')}` : ''}
                          </div>
                          <div className="truncate text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {conn.username}@{conn.host}
                            {conn.port !== 22 ? `:${conn.port}` : ''}
                            {conn.proxyJump ? ` · ${t('sidebar.jumpHostTag')}` : ''}
                          </div>
                        </div>
                      </button>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditConnection(conn)}
                          title={t('sidebar.editConnection')}
                          className="p-1 rounded hover:bg-slate-300/70 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 cursor-pointer"
                        >
                          <Edit3 size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteConnection(conn)}
                          title={t('sidebar.deleteConnection')}
                          className="p-1 rounded hover:bg-red-100 dark:hover:bg-red-950/60 text-slate-500 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* ~/.ssh/config Auto-discovered Hosts */}
        <section>
          <div className="flex items-center justify-between px-1.5 py-1">
            <button
              type="button"
              onClick={() => toggle('sshConfig')}
              className="flex items-center gap-1.5 text-[11.5px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              {openSections.sshConfig ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span className="font-mono text-[11px]">~/.ssh/config</span>
            </button>
            <button
              type="button"
              onClick={onRefreshConnections}
              title={t('sidebar.reloadSshConfig')}
              className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw size={11.5} />
            </button>
          </div>
          {openSections.sshConfig && (
            <div className="mt-1 space-y-0.5">
              {sshConfigConnections.length === 0 ? (
                <div className="px-2.5 py-1.5 text-[12px] text-slate-500 dark:text-slate-400">
                  {t('sidebar.noSshConfig')}
                </div>
              ) : (
                sshConfigConnections.map((conn) => {
                  const isBusy = connectingId === conn.id;
                  return (
                    <button
                      key={conn.id}
                      type="button"
                      disabled={isBusy}
                      onClick={() => onConnectProfile(conn)}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/80 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <KeyRound size={13.5} className="text-slate-500 dark:text-slate-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium leading-tight">
                          {conn.name}
                          {isBusy ? ` · ${t('sidebar.connecting')}` : ''}
                        </div>
                        <div className="truncate text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {conn.username}@{conn.host}
                          {conn.proxyJump ? ` · ${t('sidebar.viaProxyJump', { jump: conn.proxyJump })}` : ''}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>

        {/* Local Machine Quick Locations */}
        <section>
          <button
            type="button"
            onClick={() => toggle('local')}
            className="w-full flex items-center gap-1.5 px-1.5 py-1 text-[11.5px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
          >
            {openSections.local ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{t('sidebar.localPlaces')}</span>
          </button>
          {openSections.local && (
            <div className="mt-1 space-y-0.5">
              {(systemInfo?.quickPaths || [{ key: 'home', label: t('sidebar.quickHome'), path: '/' }]).map((loc) => {
                const isActive = activeSessionId === 'local' && activePath === loc.path;
                const displayLabel = localizeQuickPath(loc);
                return (
                  <button
                    key={loc.path}
                    type="button"
                    onClick={() => onSelectLocalPath(loc.path)}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-blue-600 text-white font-medium'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    {loc.path === '/' ? (
                      <HardDrive size={14} className={isActive ? 'text-white shrink-0' : 'text-slate-500 shrink-0'} />
                    ) : loc.key === 'home' ? (
                      <Home size={14} className={isActive ? 'text-white shrink-0' : 'text-blue-500 shrink-0'} />
                    ) : (
                      <Folder size={14} className={isActive ? 'text-white shrink-0' : 'text-blue-500/90 shrink-0'} />
                    )}
                    <span className="truncate">{displayLabel}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Embedded Local SFTP Debug Server Control (Hidden by default; enable in Preferences -> Developer) */}
      {showSandboxServer && (
        <div className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-[#EAECEF]/70 dark:bg-[#101319] shrink-0">
          <div className="flex items-center justify-between text-[11.5px] text-slate-600 dark:text-slate-400 mb-1.5">
            <span className="font-medium text-slate-700 dark:text-slate-300">{t('sidebar.sandboxTitle')}</span>
            <span className="font-mono tabular-nums text-[11px]">
              {sandboxStatus?.running ? `127.0.0.1:${sandboxStatus.port}` : t('sidebar.sandboxStopped')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={sandboxBusy}
              onClick={onStartAndConnectSandbox}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700/80 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <Play size={12} />
              {sandboxBusy
                ? t('sidebar.sandboxConnecting')
                : sandboxStatus?.running
                  ? t('sidebar.sandboxConnect')
                  : t('sidebar.sandboxStartAndConnect')}
            </button>
            {sandboxStatus?.running && (
              <button
                type="button"
                onClick={onStopSandbox}
                title={t('sidebar.sandboxStopTooltip')}
                className="p-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
              >
                <Square size={12} />
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
