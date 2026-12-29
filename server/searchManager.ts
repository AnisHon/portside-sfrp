import { searchFilter } from '../src/shared/fileTools.ts';
import crypto from 'node:crypto';
import type { Response } from 'express';
import type { FileEntry, SearchJob, SearchResultEntry } from '../src/shared/types.ts';
import { getSessionInfo, listDirectory } from './sessionManager.ts';

interface InternalSearchJob {
  job: SearchJob;
  abortController: AbortController;
  results: SearchResultEntry[];
  pendingMatches: SearchResultEntry[];
  lastBroadcastAt: number;
}

const searchJobs = new Map<string, InternalSearchJob>();
const sseClients = new Set<Response>();

const MAX_DEPTH = 10;
const MAX_DIRS = 2000;
const MAX_RESULTS = 500;
const MAX_HISTORY_JOBS = 40;

function writeToClients(payload: string): void {
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function registerSearchSseClient(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  sseClients.add(res);

  const snapshot = listSearches();
  res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

  const keepalive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepalive);
      sseClients.delete(res);
    }
  }, 20000);

  res.on('close', () => {
    clearInterval(keepalive);
    sseClients.delete(res);
  });
}

export function listSearches(): SearchJob[] {
  return Array.from(searchJobs.values())
    .map((item) => item.job)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function getSearchResults(jobId: string): { job: SearchJob; results: SearchResultEntry[] } | null {
  const internal = searchJobs.get(jobId);
  if (!internal) return null;
  return { job: internal.job, results: internal.results };
}

function flushMatchesAndStatus(internal: InternalSearchJob, force = false): void {
  const now = Date.now();
  if (!force && now - internal.lastBroadcastAt < 120 && internal.pendingMatches.length < 25) {
    return;
  }

  internal.job.updatedAt = now;
  internal.lastBroadcastAt = now;

  if (internal.pendingMatches.length > 0) {
    const batch = internal.pendingMatches.splice(0, internal.pendingMatches.length);
    writeToClients(
      `event: matches\ndata: ${JSON.stringify({ jobId: internal.job.id, matches: batch })}\n\n`
    );
  }

  writeToClients(`event: update\ndata: ${JSON.stringify(internal.job)}\n\n`);
}

function pruneOldSearchJobs(): void {
  if (searchJobs.size <= MAX_HISTORY_JOBS) return;
  const finished = Array.from(searchJobs.values())
    .filter((item) => item.job.status !== 'running')
    .sort((a, b) => a.job.createdAt - b.job.createdAt);

  while (searchJobs.size > MAX_HISTORY_JOBS && finished.length > 0) {
    const oldest = finished.shift()!;
    searchJobs.delete(oldest.job.id);
  }
}

export function cancelSearchJob(jobId: string): boolean {
  const internal = searchJobs.get(jobId);
  if (!internal) return false;
  if (internal.job.status !== 'running') return true;

  internal.abortController.abort();
  internal.job.status = 'cancelled';
  internal.job.completedAt = Date.now();
  flushMatchesAndStatus(internal, true);
  return true;
}

export function cancelSearchesForSession(sessionId: string): void {
  for (const internal of searchJobs.values()) {
    if (internal.job.sessionId === sessionId && internal.job.status === 'running') {
      internal.abortController.abort();
      internal.job.status = 'cancelled';
      internal.job.completedAt = Date.now();
      flushMatchesAndStatus(internal, true);
    }
  }
}

export function clearCompletedSearches(): void {
  for (const [id, item] of searchJobs.entries()) {
    if (item.job.status !== 'running') {
      searchJobs.delete(id);
    }
  }
  writeToClients(`event: snapshot\ndata: ${JSON.stringify(listSearches())}\n\n`);
}

export function startSearchJob(params: {
  sessionId: string;
  basePath: string;
  query: string;
  includeHidden: boolean;
}): SearchJob {
  const needle = params.query.trim().toLowerCase();
  const matchesEntry = searchFilter(needle);
  if (!needle) {
    throw new Error('Search query cannot be empty');
  }
  if (needle.length > 500) {
    throw new Error('Search query is too long');
  }

  const sessionInfo = getSessionInfo(params.sessionId);
  if (!sessionInfo) {
    throw new Error('Session not found or disconnected');
  }

  const id = `srch-${crypto.randomUUID()}`;
  const now = Date.now();

  const internal: InternalSearchJob = {
    job: {
      id,
      sessionId: params.sessionId,
      sessionLabel: sessionInfo.label,
      basePath: params.basePath || '/',
      query: params.query.trim(),
      includeHidden: Boolean(params.includeHidden),
      status: 'running',
      dirsScanned: 0,
      filesScanned: 0,
      matchesFound: 0,
      currentDir: params.basePath || '/',
      truncated: false,
      createdAt: now,
      updatedAt: now,
    },
    abortController: new AbortController(),
    results: [],
    pendingMatches: [],
    lastBroadcastAt: 0,
  };

  searchJobs.set(id, internal);
  pruneOldSearchJobs();
  flushMatchesAndStatus(internal, true);

  const run = async () => {
    const signal = internal.abortController.signal;
    try {
      const rootListing = await listDirectory(params.sessionId, params.basePath || '/');
      if (signal.aborted) {
        if (internal.job.status === 'running') {
          internal.job.status = 'cancelled';
          internal.job.completedAt = Date.now();
          flushMatchesAndStatus(internal, true);
        }
        return;
      }

      const root = rootListing.path;
      internal.job.basePath = root;
      internal.job.currentDir = root;

      const queue: { dir: string; depth: number; preloaded?: FileEntry[] }[] = [
        { dir: root, depth: 0, preloaded: rootListing.entries },
      ];

      while (queue.length > 0 && internal.results.length < MAX_RESULTS && internal.job.dirsScanned < MAX_DIRS) {
        if (signal.aborted) break;

        const { dir, depth, preloaded } = queue.shift()!;
        internal.job.currentDir = dir;
        internal.job.dirsScanned++;

        let listing: FileEntry[];
        if (preloaded) {
          listing = preloaded;
        } else {
          try {
            const listed = await listDirectory(params.sessionId, dir);
            listing = listed.entries;
          } catch {
            // Skip unreadable directory or exit if aborted
            if (signal.aborted) break;
            flushMatchesAndStatus(internal, false);
            continue;
          }
        }

        if (signal.aborted) break;

        for (const entry of listing) {
          if (signal.aborted) break;
          if (!params.includeHidden && entry.hidden) continue;

          internal.job.filesScanned++;

          if (matchesEntry(entry)) {
            const rel = entry.path.startsWith(root)
              ? entry.path.slice(root.length).replace(/^[/\\]+/, '')
              : entry.name;
            const match: SearchResultEntry = { ...entry, relativePath: rel || entry.name };
            internal.results.push(match);
            internal.pendingMatches.push(match);
            internal.job.matchesFound = internal.results.length;
            if (internal.results.length >= MAX_RESULTS) {
              internal.job.truncated = true;
              break;
            }
          }

          if (entry.kind === 'directory' && depth < MAX_DEPTH) {
            queue.push({ dir: entry.path, depth: depth + 1 });
          }
        }

        flushMatchesAndStatus(internal, false);

        // Yield briefly to event loop so cancel requests and other SFTP operations remain responsive
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      if (queue.length > 0 && internal.job.dirsScanned >= MAX_DIRS) {
        internal.job.truncated = true;
      }

      if (signal.aborted) {
        internal.job.status = 'cancelled';
        internal.job.completedAt = Date.now();
        flushMatchesAndStatus(internal, true);
        return;
      }

      internal.job.status = 'completed';
      internal.job.completedAt = Date.now();
      flushMatchesAndStatus(internal, true);
    } catch (err) {
      if (signal.aborted) {
        internal.job.status = 'cancelled';
      } else {
        internal.job.status = 'failed';
        internal.job.error = err instanceof Error ? err.message : 'Search failed';
      }
      internal.job.completedAt = Date.now();
      flushMatchesAndStatus(internal, true);
    }
  };

  void run();
  return internal.job;
}
