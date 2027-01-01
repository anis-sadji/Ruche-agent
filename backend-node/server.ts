import dotenv from 'dotenv';
dotenv.config();
import express from 'express';
import cors from 'cors';
import http from 'http';
import './db'; // ensures schema exists before anything else runs

import { router as conversationRoutes } from './conversations/routes';
import { router as settingsRoutes } from './settings/routes';
import { router as skillsRoutes } from './skills/routes';
import { router as memoryRoutes } from './memory/routes';
import { router as mcpRoutes } from './mcp/routes';
import { router as secretsRoutes } from './secrets/routes';
import { router as voiceRoutes } from './voice/routes';
import { router as authRoutes } from './auth/routes';
import { initWebSocket } from './websocket';
import { warmupEmbedder } from './agent/vector-search';
import { isProtectionAvailable } from './agent/command-protection';
import { BIND_HOST, isLoopbackOrigin, networkGuard } from './network-guard';
import { encryptStoredSecrets } from './secrets/service';
import { serveFrontend } from './serve-frontend';

try {
  const count = encryptStoredSecrets();
  if (count > 0) console.log(`[secrets] ${count} stored secret(s) encrypted.`);
} catch (e) {
  console.error('[secrets] Stored secrets could not be encrypted:', e instanceof Error ? e.message : e);
}

const app = express();
const server = http.createServer(app);
// Loading the search model can block this process for several seconds at
// startup. With Node's default of 5 seconds, it would then close a connection
// on which the interface had just sent a request.
server.keepAliveTimeout = 120_000;

app.use(networkGuard);
app.use(cors({ origin: (origin, callback) => callback(null, isLoopbackOrigin(origin)), credentials: true }));
app.use(express.json({ limit: '10mb' }));

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.use('/api/conversations', conversationRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/skills', skillsRoutes);
app.use('/api/memory', memoryRoutes);
app.use('/api/mcp-servers', mcpRoutes);
app.use('/api/secrets', secretsRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/auth', authRoutes);

const servesFrontend = serveFrontend(app);

initWebSocket(server);

const PORT = Number(process.env.PORT) || 3010;
server.listen(PORT, BIND_HOST, () => {
  // Ready before the first command, so that nobody waits for it.
  void isProtectionAvailable();
  console.log(`Node backend listening on http://localhost:${PORT}`);
  if (servesFrontend) console.log(`Ruche Agent is ready: http://localhost:${PORT}`);
});

// bge-m3's cold load takes ~150s -- start it now, in the background, so it's
// already resolved by the time tool/skill relevance search needs it on the
// first real message, instead of stalling that message for 2+ minutes.
warmupEmbedder();
