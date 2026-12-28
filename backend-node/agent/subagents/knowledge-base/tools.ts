import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { readDocumentText } from '../../tools';
import { upsertEmbedding, searchSimilar } from '../../vector-search';
import { db } from '../../../db';

const NAMESPACE = 'kb';
const MAX_CHUNK_CHARS = 1000;
const MAX_FILES_PER_INDEX_CALL = 500;
const MAX_EXTRACTED_CHARS = 2_000_000;

// Deliberately excludes .xlsx/.ods/.csv (structured/tabular -- that's
// call_file_analysis_agent's job, kept as a clean separate concern per an
// explicit user question this session about the two agents overlapping)
// and image formats (readDocumentText can't extract real text from those).
const INDEXABLE_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md', '.rtf', '.odt', '.pptx', '.odp']);

const EXCLUDE_DIR_NAMES = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv']);

function resolveInputPath(rawPath: string, workspaceDir: string): string {
  return path.isAbsolute(rawPath) ? rawPath : path.join(workspaceDir, rawPath);
}

// Simple paragraph-packing chunker -- packs whole paragraphs up to
// MAX_CHUNK_CHARS so each chunk stays a coherent, embeddable unit (per
// tool-relevance.ts's own lesson: embedding a huge blob mean-pools away the
// specific signal a search query needs to match against). A single
// paragraph bigger than the limit is hard-split as a last resort.
function chunkText(text: string, maxChars: number): string[] {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < para.length; i += maxChars) chunks.push(para.slice(i, i + maxChars));
      continue;
    }
    if (current.length + para.length + 2 > maxChars) {
      if (current) chunks.push(current);
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function collectFiles(rootPath: string): Promise<string[]> {
  const stat = await fs.stat(rootPath);
  if (stat.isFile()) return [rootPath];
  const results: string[] = [];
  async function walk(dir: string): Promise<void> {
    if (results.length >= MAX_FILES_PER_INDEX_CALL) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= MAX_FILES_PER_INDEX_CALL) return;
      if (entry.isDirectory()) {
        if (EXCLUDE_DIR_NAMES.has(entry.name)) continue;
        await walk(path.join(dir, entry.name));
      } else if (INDEXABLE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(path.join(dir, entry.name));
      }
    }
  }
  await walk(rootPath);
  return results;
}

function deleteFileChunks(filePath: string): void {
  db.prepare('DELETE FROM vector_index WHERE namespace = ? AND key LIKE ?').run(NAMESPACE, `${filePath}::chunk%`);
}

interface ChunkPayload {
  filePath: string;
  chunkIndex: number;
  text: string;
}

async function toolKbIndexPath(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) return 'Refused: path is empty.';
  const targetPath = resolveInputPath(rawPath, workspaceDir);
  if (!fsSync.existsSync(targetPath)) return `Error: path not found -- ${targetPath}`;

  let files: string[];
  try {
    files = await collectFiles(targetPath);
  } catch (e) {
    return `Error: could not read ${targetPath} -- ${e instanceof Error ? e.message : String(e)}`;
  }
  if (files.length === 0) {
    return `No indexable files found under ${targetPath} (supported: ${[...INDEXABLE_EXTENSIONS].join(', ')}).`;
  }

  const indexed: { file: string; chunks: number }[] = [];
  const skipped: { file: string; reason: string }[] = [];

  for (const file of files) {
    try {
      let text = await readDocumentText(file);
      if (!text || !text.trim()) {
        skipped.push({ file, reason: 'no extractable text (empty or unsupported content)' });
        continue;
      }
      if (text.length > MAX_EXTRACTED_CHARS) text = text.slice(0, MAX_EXTRACTED_CHARS);
      const chunks = chunkText(text, MAX_CHUNK_CHARS);
      deleteFileChunks(file);
      for (let i = 0; i < chunks.length; i++) {
        const payload: ChunkPayload = { filePath: file, chunkIndex: i, text: chunks[i] };
        await upsertEmbedding(NAMESPACE, `${file}::chunk${i}`, chunks[i], payload);
      }
      indexed.push({ file, chunks: chunks.length });
    } catch (e) {
      skipped.push({ file, reason: e instanceof Error ? e.message : String(e) });
    }
  }

  const lines = [`Indexation terminée -- ${indexed.length} fichier(s) indexé(s), ${skipped.length} ignoré(s).`];
  if (files.length >= MAX_FILES_PER_INDEX_CALL) {
    lines.push(`(Limite de ${MAX_FILES_PER_INDEX_CALL} fichiers par appel atteinte -- relance sur un sous-dossier si tout n'est pas couvert.)`);
  }
  if (indexed.length > 0) {
    lines.push('', 'Fichiers indexés :', ...indexed.map((i) => `  - ${path.basename(i.file)} (${i.chunks} passage(s)) -- ${i.file}`));
  }
  if (skipped.length > 0) {
    lines.push('', 'Ignorés :', ...skipped.map((s) => `  - ${path.basename(s.file)} : ${s.reason}`));
  }
  return lines.join('\n');
}

async function toolKbSearch(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return 'Refused: query is empty.';
  const topFiles = typeof args.top_files === 'number' && args.top_files > 0 ? Math.min(args.top_files, 10) : 5;

  const raw = await searchSimilar<ChunkPayload>(NAMESPACE, query, topFiles * 4);
  if (raw.length === 0) {
    return "Rien n'est encore indexé (ou la base est vide) -- utilise kb_index_path d'abord sur un fichier ou un dossier.";
  }

  const bestPerFile = new Map<string, (typeof raw)[number]>();
  for (const r of raw) {
    const existing = bestPerFile.get(r.payload.filePath);
    if (!existing || r.score > existing.score) bestPerFile.set(r.payload.filePath, r);
  }
  const top = [...bestPerFile.values()].sort((a, b) => b.score - a.score).slice(0, topFiles);

  const lines = [`Résultats pour "${query}" (${top.length} document(s) pertinent(s)) :`, ''];
  for (const r of top) {
    lines.push(`=== ${r.payload.filePath} (pertinence ${(r.score * 100).toFixed(0)}%) ===`);
    lines.push(r.payload.text.length > 600 ? `${r.payload.text.slice(0, 600)}...` : r.payload.text);
    lines.push('');
  }
  return lines.join('\n').trim();
}

async function toolKbListIndexed(): Promise<string> {
  const rows = db.prepare('SELECT payload FROM vector_index WHERE namespace = ?').all(NAMESPACE) as { payload: string }[];
  if (rows.length === 0) return "Rien n'est indexé pour l'instant.";
  const perFile = new Map<string, number>();
  for (const row of rows) {
    const payload = JSON.parse(row.payload) as ChunkPayload;
    perFile.set(payload.filePath, (perFile.get(payload.filePath) ?? 0) + 1);
  }
  const files = [...perFile.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  return [`${files.length} fichier(s) indexé(s), ${rows.length} passage(s) au total :`, ...files.map(([f, n]) => `  - ${f} (${n} passage(s))`)].join('\n');
}

async function toolKbRemoveIndexed(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) return 'Refused: path is empty.';
  const targetPath = resolveInputPath(rawPath, workspaceDir);

  const rows = db.prepare('SELECT key, payload FROM vector_index WHERE namespace = ?').all(NAMESPACE) as { key: string; payload: string }[];
  const isDir = fsSync.existsSync(targetPath) && fsSync.statSync(targetPath).isDirectory();
  const toDelete = rows.filter((row) => {
    const payload = JSON.parse(row.payload) as ChunkPayload;
    return isDir ? payload.filePath.startsWith(targetPath) : payload.filePath === targetPath;
  });
  if (toDelete.length === 0) return `Rien d'indexé ne correspond à ${targetPath}.`;
  const del = db.prepare('DELETE FROM vector_index WHERE namespace = ? AND key = ?');
  for (const row of toDelete) del.run(NAMESPACE, row.key);
  const uniqueFiles = new Set(toDelete.map((row) => (JSON.parse(row.payload) as ChunkPayload).filePath));
  return `${uniqueFiles.size} fichier(s) retiré(s) de la base de connaissances (${toDelete.length} passage(s) supprimé(s)).`;
}

export async function runKnowledgeBaseAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'kb_index_path':
        return await toolKbIndexPath(args, workspaceDir);
      case 'kb_search':
        return await toolKbSearch(args);
      case 'kb_list_indexed':
        return await toolKbListIndexed();
      case 'kb_remove_indexed':
        return await toolKbRemoveIndexed(args, workspaceDir);
      default:
        return `Refused: unknown knowledge-base tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
