import type { Change, Location, RenamePair } from '../shared/fileTools';
import { translate } from '../i18n/messages';
import type {
  ArchiveEntryPreviewResponse,
  ArchiveListResponse,
  ConflictAction,
  ConnectionPayload,
  ConnectionProfile,
  DirectorySuggestion,
  FileEntry,
  FileOpenPreferences,
  FileProperties,
  HostKeyChallenge,
  MediaMetadata,
  OpenMode,
  OpenTerminalRequest,
  OpenTerminalResponse,
  PreviewChunkResponse,
  PreviewResponse,
  SafetyGrantResponse,
  SafetyPrepareRequest,
  SafetyPrepareResponse,
  SafetyStatusResponse,
  SandboxStatus,
  SearchJob,
  SearchResultEntry,
  SessionInfo,
  SystemInfo,
  TerminalStatusResponse,
  TransferJob,
} from '../shared/types';

function grantHeaders(grantToken: string): Record<string, string> {
  return { 'X-Portside-Write-Grant': grantToken };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || translate('common.requestFailed', { status: res.status }));
  }
  return data as T;
}

export const api = {
  compare(left: Location, right: Location, signal: AbortSignal) {
    return requestJson<{ id: string; changes: Change[] }>('/api/tools/compare', {
      method: 'POST', body: JSON.stringify({ left, right }), signal,
    });
  },
  sync(id: string, token: string, signal: AbortSignal) {
    return requestJson('/api/tools/sync', { method: 'POST', headers: grantHeaders(token), body: JSON.stringify({ id }), signal });
  },
  organize(sessionId: string, pairs: RenamePair[], token: string) {
    return requestJson<RenamePair[]>('/api/tools/organize', {
      method: 'POST', headers: grantHeaders(token), body: JSON.stringify({ sessionId, pairs }),
    });
  },
  getSystemInfo(): Promise<SystemInfo> {
    return requestJson('/api/system');
  },

  getSandboxStatus(): Promise<SandboxStatus> {
    return requestJson('/api/sandbox/status');
  },

  startSandbox(): Promise<SandboxStatus> {
    return requestJson('/api/sandbox/start', { method: 'POST' });
  },

  stopSandbox(): Promise<SandboxStatus> {
    return requestJson('/api/sandbox/stop', { method: 'POST' });
  },

  listConnections(): Promise<{ saved: ConnectionProfile[]; sshConfig: ConnectionProfile[] }> {
    return requestJson('/api/connections');
  },

  importProfiles(data: unknown): Promise<ConnectionProfile[]> {
    return requestJson('/api/connections/import', { method: 'POST', body: JSON.stringify(data) });
  },

  saveConnection(payload: ConnectionPayload): Promise<ConnectionProfile> {
    return requestJson('/api/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteConnection(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  listSessions(): Promise<SessionInfo[]> {
    return requestJson('/api/sessions');
  },

  connectSession(
    payload: ConnectionPayload
  ): Promise<{ status: 'connected'; session: SessionInfo } | { status: 'host_key_required'; challenge: HostKeyChallenge }> {
    return requestJson('/api/sessions/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  resolveHostKey(params: {
    challengeId: string;
    accept: boolean;
    saveToKnownHosts?: boolean;
    replaceExisting?: boolean;
  }): Promise<{ accepted: boolean; session?: SessionInfo }> {
    return requestJson('/api/sessions/host-key', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  disconnectSession(sessionId: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  },

  reconnectSession(
    sessionId: string
  ): Promise<{ status: 'connected'; session: SessionInfo } | { status: 'host_key_required'; challenge: HostKeyChallenge }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/reconnect`, {
      method: 'POST',
    });
  },

  listDirectory(sessionId: string, dirPath: string): Promise<{ path: string; entries: FileEntry[] }> {
    return requestJson(
      `/api/fs/list?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(dirPath)}`
    );
  },

  listSubdirectories(
    sessionId: string,
    dirPath: string,
    prefix = '',
    limit = 60
  ): Promise<{ baseDir: string; directories: DirectorySuggestion[] }> {
    return requestJson(
      `/api/fs/subdirs?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(dirPath)}&prefix=${encodeURIComponent(prefix)}&limit=${encodeURIComponent(String(limit))}`
    );
  },

  getMediaMetadata(sessionId: string, targetPath: string, signal?: AbortSignal): Promise<MediaMetadata> {
    return requestJson(
      `/api/fs/media-meta?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(targetPath)}`,
      { signal }
    );
  },

  getProperties(sessionId: string, targetPath: string, includeHash = false, signal?: AbortSignal): Promise<FileProperties> {
    return requestJson(
      `/api/fs/properties?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(targetPath)}&hash=${includeHash ? '1' : '0'}`,
      { signal }
    );
  },

  getPreferences(): Promise<FileOpenPreferences> {
    return requestJson('/api/preferences');
  },

  async savePreferences(prefs: FileOpenPreferences): Promise<FileOpenPreferences> {
    if (window.portsideDesktop) {
      const saved = await window.portsideDesktop.savePreferences(prefs);
      await requestJson('/api/transfers/preferences', { method: 'POST' });
      return saved;
    }
    return requestJson('/api/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    });
  },

  previewFile(
    sessionId: string,
    targetPath: string,
    mode: OpenMode = 'auto',
    confirmed = false,
    signal?: AbortSignal
  ): Promise<PreviewResponse> {
    return requestJson(
      `/api/fs/preview?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(targetPath)}&mode=${encodeURIComponent(mode)}&confirmed=${confirmed ? '1' : '0'}`,
      { signal }
    );
  },

  previewFileChunk(
    sessionId: string,
    targetPath: string,
    mode: 'text' | 'hex',
    offset: number,
    length?: number,
    signal?: AbortSignal
  ): Promise<PreviewChunkResponse> {
    const lenParam = length ? `&length=${encodeURIComponent(String(length))}` : '';
    return requestJson(
      `/api/fs/preview-chunk?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(targetPath)}&mode=${encodeURIComponent(mode)}&offset=${encodeURIComponent(String(offset))}${lenParam}`,
      { signal }
    );
  },

  listArchive(sessionId: string, archivePath: string): Promise<ArchiveListResponse> {
    return requestJson(
      `/api/fs/archive/list?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(archivePath)}`
    );
  },

  previewArchiveEntry(
    sessionId: string,
    archivePath: string,
    entryPath: string
  ): Promise<ArchiveEntryPreviewResponse> {
    return requestJson(
      `/api/fs/archive/preview?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(archivePath)}&entry=${encodeURIComponent(entryPath)}`
    );
  },

  getArchiveEntryStreamUrl(
    sessionId: string,
    archivePath: string,
    entryPath: string,
    download = false
  ): string {
    return `/api/fs/archive/stream?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(archivePath)}&entry=${encodeURIComponent(entryPath)}&download=${download ? '1' : '0'}`;
  },

  getSafetyStatus(): Promise<SafetyStatusResponse> {
    return requestJson('/api/safety/status');
  },

  prepareWriteAuth(req: SafetyPrepareRequest): Promise<SafetyPrepareResponse> {
    return requestJson('/api/safety/prepare', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  },

  authorizeWrite(prepareId: string, confirmText?: string): Promise<SafetyGrantResponse> {
    return requestJson('/api/safety/authorize', {
      method: 'POST',
      body: JSON.stringify({ prepareId, confirmText }),
    });
  },

  revokeAllWriteGrants(): Promise<{ ok: boolean; revokedCount: number; status: SafetyStatusResponse }> {
    return requestJson('/api/safety/revoke-all', { method: 'POST' });
  },

  async writeTextFile(
    sessionId: string,
    targetPath: string,
    content: string,
    grantToken: string,
    original: string
  ): Promise<{ ok: boolean }> {
    const expectedHash = sessionId === 'local' ? undefined : Array.from(new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(original))
    ), byte => byte.toString(16).padStart(2, '0')).join('');
    return requestJson('/api/fs/write-text', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify({ sessionId, path: targetPath, content, expectedHash }),
    });
  },

  mkdir(
    sessionId: string,
    parentPath: string,
    name: string,
    grantToken: string
  ): Promise<{ ok: boolean; path: string }> {
    return requestJson('/api/fs/mkdir', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify({ sessionId, parentPath, name }),
    });
  },

  createFile(
    sessionId: string,
    parentPath: string,
    name: string,
    content = '',
    grantToken = ''
  ): Promise<{ ok: boolean; path: string }> {
    return requestJson('/api/fs/create-file', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify({ sessionId, parentPath, name, content }),
    });
  },

  rename(
    sessionId: string,
    oldPath: string,
    newName: string,
    grantToken: string
  ): Promise<{ ok: boolean; path: string }> {
    return requestJson('/api/fs/rename', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify({ sessionId, oldPath, newName }),
    });
  },

  deletePaths(sessionId: string, paths: string[], grantToken: string): Promise<{ ok: boolean }> {
    return requestJson('/api/fs/delete', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify({ sessionId, paths }),
    });
  },

  chmod(
    sessionId: string,
    paths: string[],
    mode: string,
    recursive = false,
    grantToken = ''
  ): Promise<{ ok: boolean }> {
    return requestJson('/api/fs/chmod', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify({ sessionId, paths, mode, recursive }),
    });
  },

  search(sessionId: string, dirPath: string, query: string, includeHidden: boolean): Promise<{ results: SearchResultEntry[] }> {
    return requestJson(
      `/api/fs/search?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(dirPath)}&q=${encodeURIComponent(query)}&hidden=${includeHidden ? '1' : '0'}`
    );
  },

  startSearch(params: {
    sessionId: string;
    path: string;
    query: string;
    includeHidden: boolean;
  }): Promise<SearchJob> {
    return requestJson('/api/search/start', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  cancelSearch(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/search/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  },

  clearCompletedSearches(): Promise<{ ok: boolean }> {
    return requestJson('/api/search/clear', { method: 'POST' });
  },

  getSearchResults(id: string): Promise<{ job: SearchJob; results: SearchResultEntry[] }> {
    return requestJson(`/api/search/${encodeURIComponent(id)}/results`);
  },

  startCopyOrMove(params: {
    sourceSessionId: string;
    sourcePaths: string[];
    targetSessionId: string;
    targetDir: string;
    mode: 'copy' | 'move';
    conflictPolicy?: ConflictAction;
    grantToken: string;
  }): Promise<TransferJob> {
    const { grantToken, ...payload } = params;
    return requestJson('/api/transfers/copy-move', {
      method: 'POST',
      headers: grantHeaders(grantToken),
      body: JSON.stringify(payload),
    });
  },

  uploadFiles(params: {
    targetSessionId: string;
    targetDir: string;
    files: { file: File; relativePath: string }[];
    conflictPolicy?: ConflictAction;
    grantToken: string;
  }): Promise<TransferJob> {
    const form = new FormData();
    form.append('targetSessionId', params.targetSessionId);
    form.append('targetDir', params.targetDir);
    if (params.conflictPolicy) form.append('conflictPolicy', params.conflictPolicy);
    form.append('relativePaths', JSON.stringify(params.files.map((f) => f.relativePath)));
    for (const item of params.files) {
      form.append('files', item.file, item.file.name);
    }
    return requestJson('/api/transfers/upload', {
      method: 'POST',
      headers: grantHeaders(params.grantToken),
      body: form,
    });
  },

  setTransferPaused(id: string, paused: boolean): Promise<{ ok: boolean }> {
    return requestJson(`/api/transfers/${encodeURIComponent(id)}/pause`, {
      method: 'POST', body: JSON.stringify({ paused }),
    });
  },

  retryTarget(id: string): Promise<{ sessionId: string; sourceSessionId?: string } | null> {
    return requestJson(`/api/transfers/${encodeURIComponent(id)}/retry`);
  },

  cancelTransfer(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/transfers/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  },

  retryTransfer(id: string, grantToken: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/transfers/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      headers: grantHeaders(grantToken),
    });
  },

  resolveConflict(id: string, action: ConflictAction, applyToAll: boolean): Promise<{ ok: boolean }> {
    return requestJson(`/api/transfers/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action, applyToAll }),
    });
  },

  clearCompletedTransfers(): Promise<{ ok: boolean }> {
    return requestJson('/api/transfers/clear', { method: 'POST' });
  },

  getDownloadFileUrl(sessionId: string, filePath: string): string {
    return `${window.location.origin}/api/fs/stream?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(filePath)}&download=1`;
  },

  async downloadEntries(sessionId: string, entries: FileEntry[]): Promise<void> {
    if (entries.length === 0) return;
    if (entries.length === 1 && entries[0].kind === 'file') {
      const a = document.createElement('a');
      a.href = api.getDownloadFileUrl(sessionId, entries[0].path);
      a.download = entries[0].name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    const res = await fetch('/api/fs/download-archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, paths: entries.map((e) => e.path) }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error((errData as { error?: string }).error || translate('toast.downloadFailed'));
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = entries.length === 1 ? `${entries[0].name}.zip` : `portside-${entries.length}-items.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  getTerminalStatus(): Promise<TerminalStatusResponse> {
    return requestJson('/api/terminal/status');
  },

  openInTerminal(payload: OpenTerminalRequest): Promise<OpenTerminalResponse> {
    return requestJson('/api/terminal/open', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

/**
 * Recursively traverse dropped Finder / Dolphin files and folders via webkitGetAsEntry.
 */
export async function extractDroppedFiles(
  dataTransfer: DataTransfer
): Promise<{ file: File; relativePath: string }[]> {
  const results: { file: File; relativePath: string }[] = [];

  const readEntry = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      await new Promise<void>((resolve) => {
        fileEntry.file(
          (file) => {
            results.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name });
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      await new Promise<void>((resolve) => {
        const readBatch = () => {
          reader.readEntries(
            async (entries) => {
              if (entries.length === 0) return resolve();
              for (const child of entries) {
                await readEntry(child, nextPrefix);
              }
              readBatch();
            },
            () => resolve()
          );
        };
        readBatch();
      });
    }
  };

  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length > 0) {
    for (const entry of entries) {
      await readEntry(entry, '');
    }
    return results;
  }

  for (const file of Array.from(dataTransfer.files || [])) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    results.push({ file, relativePath: rel });
  }
  return results;
}
