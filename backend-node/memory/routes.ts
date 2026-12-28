import express from 'express';
import { addMemoryEntry, listMemoryEntries, replaceMemoryEntry, removeMemoryEntry, type MemoryKind } from '../agent/memory-store';

export const router = express.Router();

router.get('/', (req, res) => {
  res.json(listMemoryEntries());
});

router.post('/', (req, res) => {
  const { kind, content } = req.body ?? {};
  if (kind !== 'user' && kind !== 'project') return res.status(400).json({ error: 'kind must be "user" or "project"' });
  const { entry, error } = addMemoryEntry(kind as MemoryKind, String(content ?? ''));
  if (error) return res.status(400).json({ error });
  res.json(entry);
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const { content } = req.body ?? {};
  const { entry, error } = replaceMemoryEntry(id, String(content ?? ''));
  if (error) return res.status(400).json({ error });
  res.json(entry);
});

router.delete('/:id', (req, res) => {
  const { removed } = removeMemoryEntry(Number(req.params.id));
  res.json({ success: removed });
});
