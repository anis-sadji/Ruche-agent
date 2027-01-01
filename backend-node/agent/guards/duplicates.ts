// Work the model is about to do a second time: the same document under
// another name, or a file it has just read.

// Real bug found live 2026-08-18, DB-forensics on a real transcript --
// TWICE now, despite an explicit "don't do this" rule added to the office
// sub-agent's own system prompt after the FIRST occurrence: when a file
// lock (see epermStreakByPath above) stops it from finishing a document,
// the model's own recovery instinct is to create a brand-new file under a
// "_v2"-suffixed name instead of retrying the original -- prose alone
// proved unreliable here exactly the way it has for other rules in this
// codebase (see [[project_office_subagent]]'s own repeated lesson). Fixed
// as a hard code-level guard instead of asking nicer: tracks the basename
// of every successfully create_word_document/create_pdf_document/
// create_powerpoint/write_excel'd file THIS CONVERSATION (keyed by
// conversationId, same reasoning as conversationTodoState above -- must
// survive across multiple separate call_office_agent round-trips, not
// just one runExecutorLoop). A later create-call whose path is the SAME
// name with a "_v2"/"_2"/"(2)"/"-copy"/"-new"-style suffix appended is
// redirected back to the ORIGINAL real path instead of being allowed to
// create an actual second file.
const successfulCreationsByConv = new Map<string, Map<string, string>>();
const CREATE_DOC_TOOL_NAMES = new Set(['create_word_document', 'create_pdf_document', 'create_powerpoint', 'write_excel']);
function duplicateCheckKey(filePath: string): string {
  const base = (filePath.split(/[\\/]/).pop() ?? filePath).toLowerCase();
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  const cleanedStem = stem.replace(/[\s_-]*(v\d+|copy|new|final|\(\d+\))$/i, '');
  return cleanedStem + ext;
}

const baseName = (filePath: string): string => (filePath.split(/[\\/]/).pop() ?? filePath).toLowerCase();

const isDocumentCreation = (toolName: string, args: Record<string, unknown>): args is { path: string } =>
  CREATE_DOC_TOOL_NAMES.has(toolName) && typeof args.path === 'string' && args.path !== '';

export function duplicateDocumentHint(
  conversationId: string | undefined,
  toolName: string,
  args: Record<string, unknown>
): string | null {
  if (!conversationId || !isDocumentCreation(toolName, args)) return null;
  const thisBasename = baseName(args.path);
  const existingBasename = successfulCreationsByConv.get(conversationId)?.get(duplicateCheckKey(args.path));
  if (!existingBasename || existingBasename === thisBasename) return null;
  return (
    `Un fichier nommé "${existingBasename}" existe déjà dans cette conversation pour ce même document -- ` +
    `n'en crée PAS un second sous un nom différent ("${thisBasename}"). Utilise le chemin EXACT "` +
    `${existingBasename}" pour continuer ce même fichier. S'il est verrouillé, réessaie CE MÊME nom après ` +
    'un court instant plutôt que de le renommer.'
  );
}

// See successfulCreationsByConv's own doc comment above. Recorded
// on the FIRST success only (never overwritten) -- if a duplicate
// ever does slip through despite the interception above, later
// calls should still redirect back to the ORIGINAL file, not the
// duplicate.
export function rememberCreatedDocument(
  conversationId: string | undefined,
  toolName: string,
  args: Record<string, unknown>,
  result: string
): void {
  if (!conversationId || !isDocumentCreation(toolName, args)) return;
  if (/^Error|n'a pas pu être traité|EPERM|verrouillé|^Cannot /i.test(result)) return;
  const created = successfulCreationsByConv.get(conversationId) ?? new Map<string, string>();
  successfulCreationsByConv.set(conversationId, created);
  const key = duplicateCheckKey(args.path);
  if (!created.has(key)) created.set(key, baseName(args.path));
}

// Real bug found live 2026-08-18, DB-forensics on a real transcript,
// the user's own explicit complaint ("avant les 4 types de doc me
// prenait au max 15 tâches et là ça explose"): before converting a
// Word doc to PDF, the office_subagent read the SAME file twice with
// two different tools back to back -- read_document_text (a clean,
// already-parsed text dump) immediately followed by read_file on
// "path::word/document.xml" (the raw, verbose OOXML) -- doubling both
// the tool round-trips AND the tokens spent on redundant content
// already sitting in its own context. Tracked here per turn (any path
// read via EITHER tool marks it read; the other tool on the SAME path
// afterward is redirected instead of dispatched for real) since both
// read the same underlying file content, just in different shapes.
export class ReadFiles {
  #paths = new Set<string>();

  // `path::part/inside/an/archive.xml` (read_file's own compound-path
  // convention for reading one entry out of a zip-based Office file) is
  // normalized to the base file path before comparing, since both tools
  // ultimately read the SAME underlying document either way.
  alreadyReadHint(toolName: string, args: Record<string, unknown>): string | null {
    if ((toolName !== 'read_document_text' && toolName !== 'read_file') || typeof args.path !== 'string') return null;
    const basePath = args.path.split('::')[0];
    if (!this.#paths.has(basePath)) {
      this.#paths.add(basePath);
      return null;
    }
    return (
      `Ce fichier ("${basePath}") a déjà été lu plus tôt dans ce même tour, avec ${toolName === 'read_file' ? 'read_document_text' : 'read_file'}. ` +
      "Son contenu est déjà dans ton contexte -- ne le relis pas une seconde fois, utilise ce que tu as déjà."
    );
  }
}
