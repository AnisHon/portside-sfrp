import { useEffect, useRef } from 'react';
import type { SessionInfo } from '../../shared/types';
import { reconnectDelay } from '../../shared/connectionPolicy';

export function useReconnect(sessions: SessionInfo[], attemptsLimit: number | undefined, hostKeyChallenge: boolean,
  handleReconnectSession: (id: string) => Promise<void>) {
  const attempts = useRef(new Map<string, number>());
  useEffect(() => {
    const limit = attemptsLimit ?? 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const session of sessions) {
      const id = session.sessionId;
      if (session.status === 'connected' || !limit) attempts.current.delete(id);
      if (session.status !== 'disconnected' || hostKeyChallenge || session.type !== 'sftp') continue;
      const count = attempts.current.get(id) ?? 0;
      const delay = reconnectDelay(count, limit);
      if (delay !== null) {
        timers.push(setTimeout(() => {
          attempts.current.set(id, count + 1);
          void handleReconnectSession(id);
        }, delay));
      }
    }
    return () => timers.forEach(clearTimeout);
  }, [sessions, attemptsLimit, hostKeyChallenge, handleReconnectSession]);
}
