import type { IncomingMessage } from 'http';
import type { NextFunction, Request, Response } from 'express';

// The API has no login: it can read local files and run commands on behalf of
// the person at the keyboard. It must therefore only be reachable from this
// machine, and only from the app's own pages.
export const BIND_HOST = '127.0.0.1';

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTNAMES.has(url.hostname);
  } catch {
    return false; // includes the opaque origin "null"
  }
}

// Browsers send Origin on POSTs, WebSockets and any cross-site request whose
// response a page can read, and scripts cannot forge it. A missing Origin is
// accepted: same-origin GETs, the OAuth redirects and curl do not send one.
export function isLoopbackOrigin(origin: string | undefined): boolean {
  return origin === undefined || isLoopbackUrl(origin);
}

// Checking Host as well blocks DNS rebinding, where a remote domain is made to
// resolve to 127.0.0.1 so that its requests look same-origin.
export function isTrustedRequest(req: Pick<IncomingMessage, 'headers'>): boolean {
  const { host, origin } = req.headers;
  return !!host && isLoopbackUrl(`http://${host}`) && isLoopbackOrigin(origin);
}

export function networkGuard(req: Request, res: Response, next: NextFunction): void {
  if (isTrustedRequest(req)) {
    next();
    return;
  }
  res.status(403).json({ error: 'Forbidden: this API only accepts requests from the local app.' });
}
