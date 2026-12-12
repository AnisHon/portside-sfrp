import type express from 'express';
import {
  getSafetyStatus,
  issueWriteGrant,
  prepareWriteAuthorization,
  revokeAllWriteGrants,
} from '../safetyLock.ts';
import { getSessionInfo, joinSessionPath, statPath } from '../sessionManager.ts';
import type { SafetyPrepareRequest } from '../../src/shared/types.ts';
import { sendRouteError } from './helpers.ts';

export function registerSafetyRoutes(app: express.Express): void {
  // Hard Read-Only Safety Lock & Single-Use Temporary Authorization
  app.get('/api/safety/status', (_req, res) => {
    res.json(getSafetyStatus());
  });

  app.post('/api/safety/prepare', async (req, res) => {
    try {
      const payload = req.body as SafetyPrepareRequest;
      const prepared = await prepareWriteAuthorization(payload, {
        getSessionLabel: (sid) => getSessionInfo(sid)?.label ?? sid,
        getSessionHomeDir: (sid) => getSessionInfo(sid)?.homeDir,
        statPath,
        joinPath: joinSessionPath,
      });
      res.json(prepared);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/safety/authorize', (req, res) => {
    try {
      const { prepareId, confirmText } = req.body as { prepareId?: string; confirmText?: string };
      if (!prepareId) {
        return res.status(400).json({ error: '缺少 prepareId 参数' });
      }
      const grant = issueWriteGrant(prepareId, confirmText);
      res.json(grant);
    } catch (err) {
      sendRouteError(res, err);
    }
  });

  app.post('/api/safety/revoke-all', (_req, res) => {
    const revokedCount = revokeAllWriteGrants();
    res.json({ ok: true, revokedCount, status: getSafetyStatus() });
  });
}
