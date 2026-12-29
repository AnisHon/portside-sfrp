import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type { SearchResultEntry } from '../../shared/types';
import type { FilePaneProps } from './FilePane';

type Props = Pick<FilePaneProps, 'tab' | 'searchJobs' | 'onCancelSearch' | 'onSearchStarted' |
  'registerSearchMatchListener' | 'onNotify'> & { setError: (err: string | null) => void };

export function usePaneSearch({ tab, searchJobs, onCancelSearch, onSearchStarted, registerSearchMatchListener,
  onNotify, setError }: Props) {
  const { t } = useI18n();
  const [searchResults, setSearchResults] = useState<SearchResultEntry[] | null>(null);
  const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
  const activeSearchIdRef = useRef<string | null>(null);
  const searchEpochRef = useRef(0);
  const searchUnsubRef = useRef<(() => void) | null>(null);
  const activeSearchJob = useMemo(
    () => (activeSearchId ? searchJobs.find((j) => j.id === activeSearchId) ?? null : null),
    [activeSearchId, searchJobs]
  );
  const isSearching = activeSearchJob?.status === 'running';

  const detachAndCancelActiveSearch = useCallback(
    (options?: { keepResults?: boolean }) => {
      searchEpochRef.current += 1;
      const currentId = activeSearchIdRef.current;
      if (searchUnsubRef.current) {
        searchUnsubRef.current();
        searchUnsubRef.current = null;
      }
      if (currentId) {
        onCancelSearch(currentId);
      }
      if (!options?.keepResults) {
        activeSearchIdRef.current = null;
        setActiveSearchId(null);
        setSearchResults(null);
      }
    },
    [onCancelSearch]
  );

  // Cancel any running search owned by this pane on unmount (e.g. closing split pane)
  useEffect(() => {
    return () => {
      searchEpochRef.current++;
      if (searchUnsubRef.current) {
        searchUnsubRef.current();
        searchUnsubRef.current = null;
      }
      if (activeSearchIdRef.current) {
        onCancelSearch(activeSearchIdRef.current);
        activeSearchIdRef.current = null;
      }
    };
  }, [onCancelSearch]);

  const runRecursiveSearch = async () => {
    const q = tab.searchQuery.trim();
    if (!q) {
      detachAndCancelActiveSearch();
      return;
    }

    // Cancel any previous search owned by this pane before starting a new one
    detachAndCancelActiveSearch();
    const myEpoch = ++searchEpochRef.current;
    setError(null);
    setSearchResults([]);

    try {
      const job = await api.startSearch({
        sessionId: tab.sessionId,
        path: tab.path,
        query: q,
        includeHidden: tab.showHidden,
      });

      // Guard: if user already navigated away or started another search while startSearch was in flight
      if (myEpoch !== searchEpochRef.current) {
        onCancelSearch(job.id);
        return;
      }

      activeSearchIdRef.current = job.id;
      setActiveSearchId(job.id);
      onSearchStarted(job);

      // Subscribe to live incremental SSE match batches for this job
      searchUnsubRef.current = registerSearchMatchListener(job.id, (batch) => {
        if (activeSearchIdRef.current !== job.id) return;
        setSearchResults((prev) => {
          const base = prev ?? [];
          if (batch.length === 0) return base;
          const seen = new Set(base.map((item) => item.path));
          const merged = [...base];
          for (const item of batch) {
            if (!seen.has(item.path)) {
              seen.add(item.path);
              merged.push(item);
            }
          }
          return merged;
        });
      });

      // Hydrate any matches already emitted before listener registration
      const initial = await api.getSearchResults(job.id).catch(() => null);
      if (initial && activeSearchIdRef.current === job.id) {
        setSearchResults((prev) => {
          const base = prev ?? [];
          const seen = new Set(base.map((item) => item.path));
          const merged = [...base];
          for (const item of initial.results) {
            if (!seen.has(item.path)) {
              seen.add(item.path);
              merged.push(item);
            }
          }
          return merged;
        });
      }
    } catch (err) {
      if (myEpoch === searchEpochRef.current) {
        setSearchResults(null);
        setActiveSearchId(null);
        activeSearchIdRef.current = null;
        onNotify(err instanceof Error ? err.message : t('toast.searchFailed'), 'error');
      }
    }
  };

  const handleCancelCurrentSearch = () => {
    if (!activeSearchIdRef.current) return;
    detachAndCancelActiveSearch({ keepResults: true });
    onNotify(t('toast.searchCancelled'));
  };

  return { searchResults, setSearchResults, isSearching, activeSearchJob, detachAndCancelActiveSearch,
    runRecursiveSearch, handleCancelCurrentSearch };
}
