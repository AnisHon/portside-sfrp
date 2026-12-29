import type { RequestHandler } from 'express';
import { timingSafeEqual } from 'node:crypto';

export function desktopSession(token: string): RequestHandler {
  const expected = Buffer.from(token);
  return (req, res, next) => {
    const actual = Buffer.from(req.get('x-portside-session') ?? '');
    const origin = req.get('origin');
    const host = '127.0.0.1:' + req.socket.localPort;
    if (req.get('host') !== host || (origin && origin !== 'http://' + host) ||
        actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.status(403).end();
      return;
    }
    delete req.headers['x-portside-session'];
    next();
  };
}
