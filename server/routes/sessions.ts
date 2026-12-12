import type express from 'express';
import { cancelSearchesForSession } from '../searchManager.ts';
import {
  connectSshSession,
  disconnectSession,
  listActiveSessions,
  reconnectSshSession,
  registerSessionSseClient,
  resolveHostKeyChallenge,
} from '../sessionManager.ts';
import type { ConnectionPayload } from '../../src/shared/types.ts';
import { getErrorMessage } from './helpers.ts';

export function registerSessionRoutes(app: express.Express): void {
  // Active sessions & SSH connect / disconnect detection SSE / in-place reconnect / host key verification
  app.get('/api/sessions/events', (_req, res) => {
    registerSessionSseClient(res);
  });

  app.get('/api/sessions', (_req, res) => {
    res.json(listActiveSessions());
  });

  app.post('/api/sessions/connect', async (req, res) => {
    try {
      const payload = req.body as ConnectionPayload;
      const result = await connectSshSession(payload);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/sessions/:sessionId/reconnect', async (req, res) => {
    try {
      const result = await reconnectSshSession(req.params.sessionId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/sessions/host-key', async (req, res) => {
    try {
      const { challengeId, accept, saveToKnownHosts, replaceExisting } = req.body as {
        challengeId: string;
        accept: boolean;
        saveToKnownHosts?: boolean;
        replaceExisting?: boolean;
      };
      if (!challengeId) return res.status(400).json({ error: '缺少 challengeId' });
      const result = await resolveHostKeyChallenge(
        challengeId,
        Boolean(accept),
        saveToKnownHosts !== false,
        Boolean(replaceExisting)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.delete('/api/sessions/:sessionId', (req, res) => {
    cancelSearchesForSession(req.params.sessionId);
    const ok = disconnectSession(req.params.sessionId);
    res.json({ ok });
  });
}
