import { useState, useRef, useCallback, useEffect, type Dispatch, type SetStateAction } from 'react';
import type { SearchJob, SearchResultEntry, TransferJob } from '../../shared/types';

export function useActivity(setRefreshTick: Dispatch<SetStateAction<number>>, refreshSafetyStatus: () => void) {
  const [transfers, setTransfers] = useState<TransferJob[]>([]);
  const [searchJobs, setSearchJobs] = useState<SearchJob[]>([]);
  const searchMatchListenersRef = useRef<Map<string, Set<(matches: SearchResultEntry[]) => void>>>(
    new Map()
  );

  // Subscribe to SSE transfer updates
  useEffect(() => {
    const es = new EventSource('/api/transfers/events');
    es.addEventListener('snapshot', (e) => {
      try {
        const list = JSON.parse((e as MessageEvent).data) as TransferJob[];
        setTransfers(list);
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('update', (e) => {
      try {
        const job = JSON.parse((e as MessageEvent).data) as TransferJob;
        setTransfers((prev) => {
          const idx = prev.findIndex((item) => item.id === job.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = job;
            return next;
          }
          return [job, ...prev];
        });
        if (
          job.status === 'completed' ||
          ((job.status === 'cancelled' || job.status === 'failed') && job.filesCompleted > 0)
        ) {
          setRefreshTick((t) => t + 1);
        }
        if (
          job.status === 'completed' ||
          job.status === 'cancelled' ||
          job.status === 'failed'
        ) {
          refreshSafetyStatus();
        }
      } catch {
        // Ignore parse error
      }
    });
    return () => es.close();
  }, [refreshSafetyStatus]);

  // Subscribe to SSE recursive search updates & streaming match batches
  useEffect(() => {
    const es = new EventSource('/api/search/events');
    es.addEventListener('snapshot', (e) => {
      try {
        const list = JSON.parse((e as MessageEvent).data) as SearchJob[];
        setSearchJobs(list);
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('update', (e) => {
      try {
        const job = JSON.parse((e as MessageEvent).data) as SearchJob;
        setSearchJobs((prev) => {
          const idx = prev.findIndex((item) => item.id === job.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = job;
            return next;
          }
          return [job, ...prev];
        });
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('matches', (e) => {
      try {
        const payload = JSON.parse((e as MessageEvent).data) as {
          jobId: string;
          matches: SearchResultEntry[];
        };
        const listeners = searchMatchListenersRef.current.get(payload.jobId);
        if (listeners) {
          for (const cb of listeners) {
            cb(payload.matches);
          }
        }
      } catch {
        // Ignore parse error
      }
    });
    return () => es.close();
  }, []);

  const registerSearchMatchListener = useCallback(
    (jobId: string, cb: (matches: SearchResultEntry[]) => void) => {
      let set = searchMatchListenersRef.current.get(jobId);
      if (!set) {
        set = new Set();
        searchMatchListenersRef.current.set(jobId, set);
      }
      set.add(cb);
      return () => {
        const current = searchMatchListenersRef.current.get(jobId);
        if (!current) return;
        current.delete(cb);
        if (current.size === 0) {
          searchMatchListenersRef.current.delete(jobId);
        }
      };
    },
    []
  );

  return { transfers, searchJobs, setSearchJobs, registerSearchMatchListener };
}
