import type express from 'express';
import { WriteLockError } from '../safetyLock.ts';

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function sendRouteError(res: express.Response, err: unknown, fallbackStatus = 400): void {
  if (err instanceof WriteLockError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  res.status(fallbackStatus).json({ error: getErrorMessage(err) });
}

export function extractGrantToken(req: express.Request): string | undefined {
  const fromHeader = req.header('x-portside-write-grant');
  if (fromHeader && fromHeader.trim()) return fromHeader.trim();
  const body = req.body as { grantToken?: unknown } | undefined;
  if (body && typeof body.grantToken === 'string' && body.grantToken.trim()) {
    return body.grantToken.trim();
  }
  return undefined;
}
