import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import archiver from 'archiver';
import axios from 'axios';
import { conversationManager, getWorkspaceDir } from './manager';
import { openApplication } from '../agent/tools';
import { isExecutableFile, isNetworkPath, isPublicUrl, publicHttpAgent, publicHttpsAgent } from '../safe-files';

export const router = express.Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

router.get('/', (req, res) => {
  const limit = Number(req.query.limit ?? 20);
  res.json(conversationManager.list(limit));
});

router.post('/', (req, res) => {
  const conversation = conversationManager.create();
  res.json(conversation);
});

router.get('/:id', (req, res) => {
  const conversation = conversationManager.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Not found' });
  res.json(conversation);
});

router.patch('/:id', (req, res) => {
  conversationManager.rename(req.params.id, String(req.body.title ?? ''));
  const conversation = conversationManager.get(req.params.id);
  res.json(conversation);
});

router.delete('/:id', (req, res) => {
  const ok = conversationManager.delete(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Not found' });
  res.json({ success: true });
});

router.get('/:id/events', (req, res) => {
  res.json(conversationManager.getEvents(req.params.id));
});

router.post('/:id/profile', (req, res) => {
  const profile = String(req.body.profile ?? '');
  if (!profile) return res.status(400).json({ error: 'profile required' });
  try {
    conversationManager.setProfile(req.params.id, profile);
  } catch (e) {
    return res.status(404).json({ error: e instanceof Error ? e.message : 'error' });
  }
  res.json(conversationManager.get(req.params.id));
});

router.post('/:id/mode', (req, res) => {
  const mode = String(req.body.mode ?? '');
  if (mode !== 'auto' && mode !== 'plan' && mode !== 'modification') {
    return res.status(400).json({ error: 'mode must be one of: auto, plan, modification' });
  }
  try {
    conversationManager.setMode(req.params.id, mode);
  } catch (e) {
    return res.status(404).json({ error: e instanceof Error ? e.message : 'error' });
  }
  res.json(conversationManager.get(req.params.id));
});

router.post('/:id/orchestration', (req, res) => {
  const orchestration = String(req.body.orchestration ?? '');
  if (orchestration !== 'single' && orchestration !== 'decompose' && orchestration !== 'team') {
    return res.status(400).json({ error: 'orchestration must be one of: single, decompose, team' });
  }
  try {
    conversationManager.setOrchestration(req.params.id, orchestration);
  } catch (e) {
    return res.status(404).json({ error: e instanceof Error ? e.message : 'error' });
  }
  res.json(conversationManager.get(req.params.id));
});

// Downloads the full trajectory (conversation metadata + every event) as a
// zip, matching the old backend's conversation export -- the workspace's
// actual files aren't included since they're already reachable via
// read_file/upload, and bundling arbitrary/binary workspace contents here
// would make this endpoint's size unbounded for no real benefit.
router.get('/:id/export', (req, res) => {
  const conversation = conversationManager.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Not found' });
  const events = conversationManager.getEvents(req.params.id);

  res.attachment(`conversation-${req.params.id}.zip`);
  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', (err) => res.status(500).end(String(err)));
  archive.pipe(res);
  archive.append(JSON.stringify(conversation, null, 2), { name: 'conversation.json' });
  archive.append(JSON.stringify(events, null, 2), { name: 'events.json' });
  archive.finalize();
});

// Downloads one file the agent read or wrote during this conversation (the
// "download" button on a FileEditorAction card) -- `path` is exactly the
// path that action used, resolved the same way tools.ts's own
// resolveInWorkspace does (relative -> inside this conversation's
// workspace, absolute -> used as-is, since write_file/read_file already
// allow writing anywhere on the PC by design, same trust model as
// execute_command).
router.get('/:id/download', (req, res) => {
  const conversation = conversationManager.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Not found' });
  const requested = String(req.query.path ?? '');
  if (!requested) return res.status(400).json({ error: 'path required' });
  const resolved = path.isAbsolute(requested) ? requested : path.join(getWorkspaceDir(req.params.id), requested);
  // Pictures in an answer load from here by themselves, and only looking for
  // a file on a network share sends the Windows login to its server.
  if (isNetworkPath(resolved)) return res.status(403).json({ error: 'Files on a network share are not read from here.' });
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return res.status(404).json({ error: 'File not found' });
  }
  // create_chart/create_infographic regularly OVERWRITE the same path
  // ("Regenerated" vs "Created") -- without this, the browser could keep
  // serving an old cached response for that same URL/path after the file's
  // real content had already changed on disk. This is a generated
  // deliverable, never a static asset -- always refetch it.
  res.set('Cache-Control', 'no-store');
  res.download(resolved);
});

// Opens a file path mentioned in the chat with its normal Windows default
// app (Excel, Word, Explorer...) instead of a browser download -- explicit
// request: "cliquer sur le chemin et ça ouvre le fichier directement".
// Existence is checked here BEFORE calling openApplication -- the path
// comes from text the model wrote, not a value this app fully controls the
// origin of, so this can't assume it's real. A path that doesn't exist
// (hallucinated, stale, or edited by hand) returns a clean 404 instead of
// silently handing an arbitrary string to Start-Process.
router.post('/:id/open-file', async (req, res) => {
  const conversation = conversationManager.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Not found' });
  const requested = String(req.body.path ?? '');
  if (!requested) return res.status(400).json({ error: 'path required' });
  const resolved = path.isAbsolute(requested) ? requested : path.join(getWorkspaceDir(req.params.id), requested);
  if (isNetworkPath(resolved)) {
    return res.status(403).json({ error: 'Files on a network share are not opened from here.' });
  }
  if (!fs.existsSync(resolved)) {
    return res.status(404).json({ error: 'File not found' });
  }
  // realpath: a link named report.pdf can point to a program.
  if (isExecutableFile(resolved) || isExecutableFile(fs.realpathSync(resolved))) {
    return res.status(403).json({ error: 'This type of file can run a program, so it is not opened from here. Open it from its folder if you trust it.' });
  }
  try {
    // openApplication never throws on a normal failure (only on abort) --
    // it resolves with a "Failed to open ...: <reason>" string instead, so
    // that has to be checked explicitly rather than relying on a catch here.
    const result = await openApplication(resolved);
    if (result.startsWith('Failed to open')) {
      return res.status(500).json({ error: result });
    }
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'error' });
  }
});

// Proxies an external image URL (from search_images results) through this
// backend so its download button actually downloads instead of just
// navigating -- verified live: browsers silently ignore the `download`
// attribute on a cross-origin <a href>, a security restriction, so a raw
// link straight to e.g. static.nike.com just opened the image in a new tab
// no matter what the anchor tag said. Same-origin document downloads above
// never had this problem because they were already same-origin. Fetching
// the image server-side and re-serving it from this app's own origin with
// an explicit Content-Disposition sidesteps the restriction the same way.
router.get('/:id/download-image', async (req, res) => {
  const conversation = conversationManager.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Not found' });
  const requested = String(req.query.url ?? '');
  let parsed: URL;
  try {
    parsed = new URL(requested);
  } catch {
    return res.status(400).json({ error: 'Invalid url' });
  }
  // Only pictures a search found: any other address could carry private data.
  const events = conversationManager.getEvents(req.params.id);
  const searches = new Set(events.filter((event) => event.tool_name === 'search_images').map((event) => event.id));
  const isFound = events.some(
    (event) =>
      event.kind === 'ObservationEvent' &&
      searches.has(event.action_id as string) &&
      ((event.observation as { content?: { text?: string }[] } | undefined)?.content ?? []).some((part) =>
        [...String(part.text ?? '').matchAll(/IMAGE_URL: (\S+)/g)].some((match) => match[1] === requested)
      )
  );
  if (!isFound) return res.status(403).json({ error: 'Not a picture of this conversation' });
  if (!isPublicUrl(parsed)) {
    return res.status(400).json({ error: 'Invalid url' });
  }
  try {
    const upstream = await axios.get(parsed.toString(), {
      responseType: 'stream',
      timeout: 15_000,
      maxContentLength: 25 * 1024 * 1024,
      proxy: false,
      httpAgent: publicHttpAgent,
      httpsAgent: publicHttpsAgent,
      beforeRedirect: (options: Record<string, any>) => {
        if (!isPublicUrl(new URL(options.href))) throw new Error('Refused: redirected to a private address');
      },
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    const contentType = String(upstream.headers['content-type'] ?? 'application/octet-stream');
    if (!/^image\//i.test(contentType)) {
      upstream.data.destroy();
      return res.status(415).json({ error: 'Not an image' });
    }
    const extFromType = contentType.split('/')[1]?.split(';')[0];
    const baseName = path.basename(parsed.pathname).split('?')[0] || 'image';
    const filename = baseName.includes('.') ? baseName : `${baseName}.${extFromType || 'jpg'}`;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[":]/g, '')}"`);
    upstream.data.pipe(res);
  } catch {
    res.status(502).json({ error: 'Failed to fetch image' });
  }
});

router.post('/:id/interrupt', (req, res) => {
  conversationManager.interrupt(req.params.id);
  res.json({ success: true });
});

router.post('/:id/respond-confirmation', (req, res) => {
  const accepted = req.body.accept === true;
  const actionId = typeof req.body.action_id === 'string' ? req.body.action_id : undefined;
  const ok = conversationManager.respondToConfirmation(req.params.id, accepted, {
    actionId,
    always: req.body.always === true
  });
  if (!ok) return res.status(404).json({ error: 'No pending confirmation' });
  res.json({ success: true });
});

router.post('/:id/respond-question', (req, res) => {
  const answer = Array.isArray(req.body.answer) ? req.body.answer.map(String) : [];
  if (!answer.length) return res.status(400).json({ error: 'answer required' });
  const ok = conversationManager.respondToQuestion(req.params.id, answer);
  if (!ok) return res.status(404).json({ error: 'No pending question' });
  res.json({ success: true });
});

router.post('/:id/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file required' });
  const workspaceDir = getWorkspaceDir(req.params.id);
  const destPath = path.join(workspaceDir, req.file.originalname);
  fs.writeFileSync(destPath, req.file.buffer);
  res.json({ path: req.file.originalname });
});

router.post('/:id/messages', (req, res) => {
  const text = String(req.body.text ?? '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  // The actual response streams over the websocket -- this request's only
  // job is to kick the turn off (or queue behind one already running).
  try {
    conversationManager.enqueueMessage(req.params.id, text);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'error';
    if (message === 'TOO_MANY_PENDING_MESSAGES') {
      return res.status(429).json({ error: 'Too many pending messages -- wait for the agent to catch up.' });
    }
    return res.status(404).json({ error: message });
  }
  res.json({ success: true });
});
