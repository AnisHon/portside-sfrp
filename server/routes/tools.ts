import crypto from 'node:crypto';
import type express from 'express';
import type { Change, Location, RenamePair } from '../../src/shared/fileTools.ts';
import { applyChanges, compareTrees, organize } from '../fileTools.ts';
import { claimWriteGrant, runWithWriteGrant } from '../safetyLock.ts';
import { extractGrantToken, sendRouteError } from './helpers.ts';

export function registerTools(app: express.Express) {
  const plans = new Map<string, { left: Location; right: Location; changes: Change[] }>();
  app.post('/api/tools/compare', async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const { left, right } = req.body;
      const changes = await compareTrees(left, right, controller.signal);
      const id = crypto.randomUUID();
      if (plans.size >= 8) plans.delete(plans.keys().next().value!);
      plans.set(id, { left, right, changes });
      setTimeout(() => plans.delete(id), 300000).unref();
      res.json({ id, changes });
    } catch (err) { sendRouteError(res, err); }
  });
  app.post('/api/tools/sync', async (req, res) => {
    try {
      const plan = plans.get(req.body.id);
      if (!plan) throw new Error('预览已过期，请重新比较');
      const { left, right, changes } = plan;
      const paths = changes.filter(c => c.action === 'add' || c.action === 'update').map(c => c.source);
      const grant = claimWriteGrant({ token: extractGrantToken(req), expectedOperation: 'copy',
        sourceSessionId: left.sessionId, sessionId: right.sessionId, expectedTargetDir: right.path, expectedPaths: paths });
      plans.delete(req.body.id);
      const controller = new AbortController();
      grant.onRevoke = () => controller.abort();
      res.once('close', () => controller.abort());
      await runWithWriteGrant(grant, () => applyChanges(left, right, changes, controller.signal));
      res.json({ ok: true });
    } catch (err) { sendRouteError(res, err); }
  });
  app.post('/api/tools/organize', async (req, res) => {
    try {
      const { sessionId, pairs }: { sessionId: string; pairs: RenamePair[] } = req.body;
      const grant = claimWriteGrant({ token: extractGrantToken(req), expectedOperation: 'organize',
        sessionId, expectedPaths: pairs.flatMap(p => [p.from, p.to]) });
      res.json(await runWithWriteGrant(grant, () => organize(sessionId, pairs)));
    } catch (err) { sendRouteError(res, err); }
  });
}
