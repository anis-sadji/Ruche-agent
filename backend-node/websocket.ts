import { WebSocketServer } from 'ws';
import type { IncomingMessage, Server } from 'http';
import { conversationManager } from './conversations/manager';
import { isTrustedRequest } from './network-guard';

export function initWebSocket(server: Server): void {
  const wss = new WebSocketServer({
    server,
    path: undefined,
    // CORS does not apply to WebSockets, so the handshake needs its own check.
    verifyClient: ({ req }: { req: IncomingMessage }) => isTrustedRequest(req)
  });

  wss.on('connection', (ws, req) => {
    // path is /ws/:id -- no session key, no resend_all query param: this is
    // a single-user localhost app, and history comes from the REST
    // /events endpoint (a plain DB read) before this socket ever opens, not
    // from a websocket replay -- so the socket only needs to carry events
    // from *now* forward.
    const match = req.url?.match(/^\/ws\/([^/?]+)/);
    const conversationId = match?.[1];
    if (!conversationId || !conversationManager.get(conversationId)) {
      ws.close(1008, 'Unknown conversation');
      return;
    }
    conversationManager.registerSocket(conversationId, ws);

    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString());
        const content: { type: string; text?: string; image_urls?: string[]; path?: string; name?: string }[] =
          parsed.content ?? [];
        const text = content
          .filter((c) => c.type === 'text')
          .map((c) => c.text ?? '')
          .join('\n');
        const images = content.filter((c) => c.type === 'image').flatMap((c) => c.image_urls ?? []);
        const files = content
          .filter((c) => c.type === 'file' && c.path && c.name)
          .map((c) => ({ path: c.path as string, name: c.name as string }));
        if (text || images.length || files.length) conversationManager.enqueueMessage(conversationId, text, images, files);
      } catch (e) {
        console.error('ws message handling failed', e);
      }
    });
  });
}
