import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import sharp from 'sharp';
import { readDocumentText } from '../../tools';

const MAX_FILES_PER_SCAN = 300;
const PREVIEW_CHARS = 220;
const TEXT_PREVIEW_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md', '.rtf', '.odt', '.pptx', '.odp', '.csv', '.json']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tiff']);

function resolveInputPath(rawPath: string, workspaceDir: string): string {
  return path.isAbsolute(rawPath) ? rawPath : path.join(workspaceDir, rawPath);
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} Go`;
}

interface FileFact {
  name: string;
  path: string;
  ext: string;
  size: string;
  modified: string;
  preview?: string;
  imageDimensions?: string;
}

async function describeFile(filePath: string): Promise<FileFact> {
  const stat = await fs.stat(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const fact: FileFact = {
    name: path.basename(filePath),
    path: filePath,
    ext: ext || '(sans extension)',
    size: humanSize(stat.size),
    modified: stat.mtime.toISOString().slice(0, 10)
  };
  if (TEXT_PREVIEW_EXTENSIONS.has(ext) && stat.size < 20 * 1024 * 1024) {
    try {
      const text = await readDocumentText(filePath);
      if (text && text.trim()) fact.preview = text.trim().slice(0, PREVIEW_CHARS).replace(/\s+/g, ' ');
    } catch {
      // no preview available -- still list the file with its other facts
    }
  } else if (IMAGE_EXTENSIONS.has(ext)) {
    try {
      const meta = await sharp(filePath).metadata();
      if (meta.width && meta.height) fact.imageDimensions = `${meta.width}x${meta.height}`;
    } catch {
      // not a readable image -- still list it
    }
  }
  return fact;
}

async function collectFiles(rootPath: string, recursive: boolean): Promise<string[]> {
  const results: string[] = [];
  async function walk(dir: string): Promise<void> {
    if (results.length >= MAX_FILES_PER_SCAN) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= MAX_FILES_PER_SCAN) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) await walk(full);
      } else {
        results.push(full);
      }
    }
  }
  await walk(rootPath);
  return results;
}

async function toolOrganizeScanFolder(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) return 'Refused: path is empty.';
  const recursive = args.recursive === true;
  const targetPath = resolveInputPath(rawPath, workspaceDir);
  if (!fsSync.existsSync(targetPath)) return `Error: folder not found -- ${targetPath}`;
  const stat = await fs.stat(targetPath);
  if (!stat.isDirectory()) return `Error: not a folder -- ${targetPath}`;

  let files: string[];
  try {
    files = await collectFiles(targetPath, recursive);
  } catch (e) {
    return `Error: could not read ${targetPath} -- ${e instanceof Error ? e.message : String(e)}`;
  }
  if (files.length === 0) return `${targetPath} contains no files${recursive ? ' (recursively)' : ' at the top level'}.`;

  const facts = await Promise.all(files.map((f) => describeFile(f).catch((e) => ({ name: path.basename(f), path: f, ext: '(erreur)', size: '?', modified: '?', preview: `Erreur : ${e instanceof Error ? e.message : String(e)}` } as FileFact))));

  const lines = [`${facts.length} fichier(s) trouvé(s) dans ${targetPath}${recursive ? ' (récursif)' : ''}${files.length >= MAX_FILES_PER_SCAN ? ` (limite de ${MAX_FILES_PER_SCAN} atteinte)` : ''} :`, ''];
  for (const f of facts) {
    let line = `- ${f.name} [${f.ext}, ${f.size}, modifié ${f.modified}]`;
    if (f.imageDimensions) line += ` -- image ${f.imageDimensions}`;
    if (f.preview) line += ` -- contenu : "${f.preview}${f.preview.length >= PREVIEW_CHARS ? '...' : ''}"`;
    lines.push(line);
    lines.push(`  chemin réel : ${f.path}`);
  }
  return lines.join('\n');
}

interface MoveRequest {
  from: string;
  to: string;
}

interface MoveResult {
  from: string;
  to: string;
  status: 'moved' | 'would_move' | 'conflict' | 'missing_source' | 'error';
  detail?: string;
}

async function toolOrganizeMoveFiles(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawMoves = Array.isArray(args.moves) ? (args.moves as unknown[]) : [];
  if (rawMoves.length === 0) return 'Refused: moves is empty -- provide at least one {from, to} pair.';
  // Safe by default: a move only actually happens on disk when dry_run is
  // explicitly false. Reorganizing many files at once is the kind of bulk,
  // moderately-hard-to-fully-undo action worth a real preview step for --
  // same "preview before confirm" pattern real file-organizer tools use.
  const dryRun = args.dry_run !== false;

  const moves: MoveRequest[] = [];
  for (const raw of rawMoves) {
    if (raw && typeof raw === 'object' && typeof (raw as any).from === 'string' && typeof (raw as any).to === 'string') {
      moves.push({ from: (raw as any).from, to: (raw as any).to });
    }
  }
  if (moves.length === 0) return 'Refused: no valid {from, to} pairs found in moves.';
  if (moves.length > 300) return `Refused: ${moves.length} moves in one call exceeds the limit (300) -- split into multiple calls.`;

  const results: MoveResult[] = [];
  for (const move of moves) {
    const from = resolveInputPath(move.from, workspaceDir);
    const to = resolveInputPath(move.to, workspaceDir);
    if (!fsSync.existsSync(from)) {
      results.push({ from, to, status: 'missing_source' });
      continue;
    }
    if (fsSync.existsSync(to) && path.resolve(to) !== path.resolve(from)) {
      results.push({ from, to, status: 'conflict', detail: 'destination already has a different file -- not overwritten' });
      continue;
    }
    if (dryRun) {
      results.push({ from, to, status: 'would_move' });
      continue;
    }
    try {
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
      results.push({ from, to, status: 'moved' });
    } catch (e) {
      results.push({ from, to, status: 'error', detail: e instanceof Error ? e.message : String(e) });
    }
  }

  const counts = results.reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1;
    return acc;
  }, {});
  const header = dryRun
    ? `Simulation (aucun fichier réellement déplacé) -- ${counts.would_move ?? 0} déplacement(s) valide(s), ${counts.conflict ?? 0} conflit(s), ${counts.missing_source ?? 0} source(s) introuvable(s). Rappelle dry_run:false pour appliquer réellement.`
    : `${counts.moved ?? 0} fichier(s) réellement déplacé(s), ${counts.conflict ?? 0} conflit(s) ignoré(s), ${counts.missing_source ?? 0} source(s) introuvable(s), ${counts.error ?? 0} erreur(s).`;

  const lines = [header, ''];
  for (const r of results) {
    lines.push(`- [${r.status}] ${r.from} -> ${r.to}${r.detail ? ` (${r.detail})` : ''}`);
  }
  return lines.join('\n');
}

export async function runFileOrganizerAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'organize_scan_folder':
        return await toolOrganizeScanFolder(args, workspaceDir);
      case 'organize_move_files':
        return await toolOrganizeMoveFiles(args, workspaceDir);
      default:
        return `Refused: unknown file-organizer tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
