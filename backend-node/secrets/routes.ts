import express from 'express';
import { db } from '../db';
import { clearSecretScrubCache } from '../agent/secret-scrub';

export const router = express.Router();

// Values never round-trip to the client once saved -- only name +
// description are listable/searchable, matching the old backend's
// secrets_router (a secret you can view again isn't much of a secret).
router.get('/', (req, res) => {
  res.json(db.prepare('SELECT name, description FROM secrets ORDER BY name').all());
});

router.post('/', (req, res) => {
  const { name, value, description } = req.body ?? {};
  if (!name || !value) return res.status(400).json({ error: 'name and value required' });
  db.prepare('INSERT OR REPLACE INTO secrets (name, value, description) VALUES (?, ?, ?)').run(
    name,
    value,
    description ?? null
  );
  clearSecretScrubCache();
  res.json({ success: true, name });
});

router.delete('/:name', (req, res) => {
  db.prepare('DELETE FROM secrets WHERE name = ?').run(req.params.name);
  clearSecretScrubCache();
  res.json({ success: true });
});
