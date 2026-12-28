import express from 'express';
import { db } from '../db';
import { getBundledSkills } from '../agent/bundled-skills';

export const router = express.Router();

router.get('/', (req, res) => {
  const userSkills = db.prepare('SELECT name, content, source FROM skills').all() as {
    name: string;
    content: string;
    source: string;
  }[];
  // Bundled (repo-shipped) skills are read-only and live on disk, not in the
  // DB -- surfaced here too so the settings screen shows the full catalog
  // the engine actually draws from (see agent/bundled-skills.ts), not just
  // user-created ones. Edit/delete are deliberately user-skills-only
  // (explicit choice) -- bundled ones can still be toggled off via
  // disabled_skills below, just not edited or removed.
  const bundled = getBundledSkills().map((s) => ({ name: s.name, content: s.content, source: 'bundled' }));
  const disabled = new Set(
    (db.prepare('SELECT name FROM disabled_skills').all() as { name: string }[]).map((r) => r.name)
  );
  const all = [...userSkills, ...bundled].map((s) => ({ ...s, enabled: !disabled.has(s.name) }));
  res.json(all);
});

router.post('/', (req, res) => {
  const { name, content } = req.body ?? {};
  if (!name || !content) return res.status(400).json({ error: 'name and content required' });
  db.prepare('INSERT OR REPLACE INTO skills (name, content, source) VALUES (?, ?, ?)').run(name, content, 'user');
  res.json({ success: true, name });
});

router.delete('/:name', (req, res) => {
  db.prepare('DELETE FROM skills WHERE name = ?').run(req.params.name);
  db.prepare('DELETE FROM disabled_skills WHERE name = ?').run(req.params.name);
  res.json({ success: true });
});

// Toggles a skill on/off without deleting it -- works for both user and
// bundled skills (see the disabled_skills table comment in db.ts for why
// this lives in its own table rather than an `enabled` column on `skills`).
router.post('/:name/toggle', (req, res) => {
  const { enabled } = req.body ?? {};
  if (enabled) {
    db.prepare('DELETE FROM disabled_skills WHERE name = ?').run(req.params.name);
  } else {
    db.prepare('INSERT OR IGNORE INTO disabled_skills (name) VALUES (?)').run(req.params.name);
  }
  res.json({ success: true, name: req.params.name, enabled: !!enabled });
});
