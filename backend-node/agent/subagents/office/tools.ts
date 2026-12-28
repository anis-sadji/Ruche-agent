import fs from 'fs/promises';
import * as fsSync from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright';
import {
  checkpointExistingFile,
  recordFileCheckpoint,
  resolveInWorkspace,
  resolveExistingFileForRead,
  readDocumentText as readDocumentTextReal,
  loadIconMarkup,
  undoCheckpointNote
} from '../../tools';

type DocSection =
  | { type: 'heading'; level?: number; text?: string; color?: string; bold?: boolean; icon?: string }
  | { type: 'paragraph'; text?: string; color?: string; bold?: boolean; italic?: boolean }
  | { type: 'bullets'; items?: string[]; color?: string }
  | { type: 'table'; rows?: string[][]; headerColor?: string }
  // Matched against real professional examples (a "OBJECTIF STRATÉGIQUE
  // MAJEUR" light-blue highlight box, a document-info banner) -- a
  // full-width colored box around a block of text, for calling out one
  // important point instead of burying it in a plain paragraph.
  | { type: 'callout'; text?: string; backgroundColor?: string; textColor?: string; icon?: string }
  // Same "cartes chiffres clés" concept as PowerPoint's stat cards (see
  // that tool's own doc comment) -- a few big bold numbers with short
  // labels, in colored boxes side by side, for a document/PDF's own KPI
  // row instead of only being available in slides.
  // No per-item `color` field, deliberately -- see renderPdfBodyHtml's
  // stats branch for why (the office sub-agent reliably picks its own
  // rainbow of "semantic" colors whenever one is offered at all). Every
  // stat card always uses the theme's own color rotation.
  | { type: 'stats'; items?: Array<{ value?: string; label?: string; icon?: string }> }
  // 2026-08-20, cross-agent synergy: the only way to get a chart/
  // infographic (a real local PNG the Visuals sub-agent already made)
  // into a document -- Word/PDF had NO image-embedding field at all
  // before this, unlike create_powerpoint's own backgroundImage. Shared
  // by create_word_document/append_word_document/create_pdf_document
  // (all three consume DocSection) so the schema only needs adding once.
  | { type: 'image'; path?: string; width?: number; caption?: string };

interface WordDocStyle {
  orientation?: 'portrait' | 'landscape';
  theme?: DocumentTheme;
}

// Community/industry research 2026-08-16 (explicit request: "regarde comment
// la communauté gère ce genre de soucis pour un rendu pro", every format, not
// just PPT): free-form generation -- asking a model to draw/write a whole
// document from a blank canvas via imperative code every single call, the
// pattern createWordDocument/createPdfDocument used until now -- is exactly
// the class of approach the wider community (and Microsoft's own Copilot)
// struggles to make reliably professional. The alternative every serious
// write-up converges on is template-based generation: a real, pre-designed
// file with its own genuine styles/theme, filled with content rather than
// built from nothing. DOCUMENT_THEME_PALETTES is the shared color/font
// identity behind the 3 real template files this app now ships (see
// template-builders/ and templates/ in this same folder) -- Word, PDF,
// PowerPoint and Excel all draw from the SAME 3 named themes so a person
// picking "modern" gets a consistent look across every format, not a
// different palette invented per engine.
type DocumentTheme = 'corporate' | 'modern' | 'bold';

interface ThemePalette {
  accent: string;
  accent2: string;
  bodyColor: string;
  zebra: string;
  totalRow: string;
  statColors: string[];
  headingFont: string;
  bodyFont: string;
  calloutBg: string;
  calloutText: string;
}

// Explicit user rule 2026-08-18, after seeing the multi-hue rotation live
// ("n'utilise pas trop de couleurs que du bleu pro, noir"): every color in
// every theme, everywhere, is now a shade of blue, near-black, or neutral
// slate/gray -- no amber, no purple, no red, no pink, no teal-as-a-
// distinct-hue (modern's old primary, 0F766E, was blue-green enough to
// read as "another color" next to true blue and got dropped too, not just
// the already-removed pure greens). The 3 themes now differ by which
// shade of blue/black dominates and by typography (Calibri/Segoe UI/
// Georgia, unchanged), not by hue family.
const DOCUMENT_THEME_PALETTES: Record<DocumentTheme, ThemePalette> = {
  corporate: {
    accent: '1F3864',
    // Real user report ("la couleur bleue est trop claire seulement"):
    // was 2E75B6, a bright medium blue -- too pale for Heading 2/3 and
    // the #2 stat card to read as "pro". Darkened to 1F4E79 (deep blue),
    // mirrored in build_word_templates.py/build_excel_templates.py/
    // build_powerpoint_templates.py's own accent2 -- see build_word_
    // templates.py's matching comment for the full reasoning.
    accent2: '1F4E79',
    bodyColor: '1A1A1A',
    zebra: 'F8FAFC',
    totalRow: 'E2E8F0',
    // Real user report 2026-08-19 ("pas de bleu clair"), same root cause as
    // the accent2 fix above but hit again in the 5-color rotation: 0284C7
    // (sky-600) sits noticeably lighter/brighter than its 4 neighbors on a
    // real KPI tile or chart, especially next to 1F3864/1E3A8A -- replaced
    // with 2C5282, a muted steel-navy that stays inside the same deep-blue
    // family without ever reading as "the pale one".
    statColors: ['1F3864', '1F4E79', '2C5282', '475569', '1E3A8A'],
    headingFont: 'Calibri',
    bodyFont: 'Calibri',
    calloutBg: 'F0F9FF',
    calloutText: '1A1A1A'
  },
  modern: {
    accent: '2563EB',
    // Real user report 2026-08-19, DB-forensics against a real deck's KPI
    // tiles ("pas de bleu clair"): 0EA5E9 (sky-500) is a genuinely PALE,
    // bright cyan-blue -- confirmed live as stat card #2 in a real
    // PowerPoint, visibly lighter than the navy/slate tiles beside it,
    // exactly the "not pro" look reported. Replaced with 1D4ED8 (blue-700),
    // a deep, saturated true blue -- still clearly distinct from `accent`
    // (2563EB) so the theme keeps two-tone contrast, but never pale.
    accent2: '1D4ED8',
    bodyColor: '27272A',
    zebra: 'EFF6FF',
    totalRow: 'DBEAFE',
    statColors: ['2563EB', '1D4ED8', '1E3A8A', '475569', '0F172A'],
    headingFont: 'Segoe UI',
    bodyFont: 'Segoe UI',
    calloutBg: 'EFF6FF',
    calloutText: '27272A'
  },
  bold: {
    accent: '111827',
    accent2: '2563EB',
    bodyColor: '18181B',
    zebra: 'F1F5F9',
    totalRow: 'E2E8F0',
    statColors: ['111827', '2563EB', '1E3A8A', '475569', '0F172A'],
    headingFont: 'Georgia',
    bodyFont: 'Calibri',
    // Inverted (dark box + accent-colored text) instead of a light tint --
    // matches the PDF engine's own bold-theme callout treatment
    // (templates/pdf/bold.html), same "high-contrast, not pastel"
    // identity this theme otherwise commits to everywhere else.
    calloutBg: '111827',
    calloutText: '60A5FA'
  }
};

function resolveTheme(theme: unknown): DocumentTheme {
  return theme === 'modern' || theme === 'bold' ? theme : 'corporate';
}

// Real template files live in ../templates/<format>/<theme>.<ext>, next to
// this compiled/ts-node-run source file -- __dirname (not workspaceDir/cwd)
// is deliberate here, these are app assets, not anything user-owned.
function wordTemplatePath(theme: DocumentTheme): string {
  return path.join(__dirname, 'templates', 'word', `${theme}.docx`);
}

function pptTemplatePath(theme: DocumentTheme): string {
  return path.join(__dirname, 'templates', 'powerpoint', `${theme}.pptx`);
}

function excelTemplatePath(theme: DocumentTheme): string {
  return path.join(__dirname, 'templates', 'excel', `${theme}.xlsx`);
}

function pdfTemplatePath(theme: DocumentTheme): string {
  return path.join(__dirname, 'templates', 'pdf', `${theme}.html`);
}

// Bug found live 2026-08-14, DB-confirmed against a real failed
// create_powerpoint call: embedding JSON.stringify(...) as literal source
// text inside a Python '''triple-quoted''' string is NOT safe just because
// there's no unescaped `'''` in it -- Python's own string-literal parser
// still processes backslash escapes inside a triple-quoted string (it's not
// a raw string), so a JSON-escaped newline (the two characters `\` `n`)
// gets collapsed into an actual raw newline by Python BEFORE json.loads()
// ever sees it -- which then correctly rejects that raw newline sitting
// inside a JSON string as "Invalid control character". Reproduced exactly:
// slide content with a real line break ("Date: 14 Août 2026\nPrésenté
// par...") crashed create_powerpoint every time. The previous
// `.replace(/'/g, "''")` "fix" targeted the wrong character entirely (that
// SQL-style doubling isn't a Python escape at all -- verified live it just
// corrupted every apostrophe in the text, "L'optimisation" ->
// "L''optimisation", without preventing the actual crash).
// Base64 sidesteps the whole class of escaping bugs instead of patching
// one character at a time: its alphabet (A-Za-z0-9+/=) can never contain a
// quote, backslash, or newline, so the encoded blob is unconditionally safe
// inside any Python string literal, no escaping logic needed at all. Every
// generated script below does `import base64` and decodes with this.
function toPythonJsonLiteral(value: unknown): string {
  const b64 = Buffer.from(JSON.stringify(value), 'utf-8').toString('base64');
  return `json.loads(base64.b64decode('${b64}').decode('utf-8'))`;
}

// Real screenshot, explicit complaint 2026-08-19 ("les carte de kpi que
// t'as faite sont nul y'as pas d'icone"): both the PPT stat cards and the
// slide title badge only ever get an icon when the model explicitly
// supplies an `icon` field (see the `if (!iconName) continue` below) --
// exactly the class of "prose-reliability" gap this whole app has hit
// repeatedly elsewhere (asking nicely in a system prompt is not the same as
// guaranteeing it in code). A real deck was produced live with 4 KPI tiles
// and not one of them had an icon -- fixed at the code level (an earlier
// round of this same feature) by ALWAYS forcing an icon via a rotating
// generic fallback (bar-chart-3/pie-chart/...) whenever no keyword
// matched. Reverted 2026-08-19 on direct, explicit user feedback next to a
// real screenshot ("l'IA utilise des icones pour tout et n'importe quoi",
// "trop de formes") -- confirmed against real design-practice research
// (not guessed): "overusing icons dilutes their impact and creates visual
// clutter... when they're inconsistent, decorative, or overused, they
// just create noise." A forced fallback icon with NO real semantic match
// is exactly that -- decorative noise, not a meaningful visual. Now
// returns null when nothing genuinely matches, and callers skip the icon
// entirely in that case (a card/stat/title WITHOUT an icon is the correct,
// intentional look now, not a gap to paper over). Keyword list widened
// with a few real gaps found live (solaire/éolien/nucléaire/hydrogène had
// no match at all, forcing an unrelated "percent" icon onto both a solar
// AND a wind energy card in the same real deck).
// Deliberately ordered most-specific-first: "Solar Energy" contains both
// "solar" and "energy" as substrings, and the FIRST matching rule wins --
// a generic "zap" rule listing "energy" as a keyword would otherwise
// shadow the much more specific "sun" match every time. Same reasoning
// for the other named energy sources below vs. the generic zap rule
// further down.
const ICON_KEYWORD_RULES: Array<{ icon: string; keywords: string[] }> = [
  { icon: 'sun', keywords: ['solaire', 'solar'] },
  { icon: 'wind', keywords: ['eolien', 'eolienne', 'vent', 'wind'] },
  { icon: 'atom', keywords: ['nucleaire', 'nuclear', 'atome', 'atomic'] },
  { icon: 'flame', keywords: ['hydrogene', 'hydrogen', 'combustible', 'fuel', 'gaz', 'gas'] },
  { icon: 'leaf', keywords: ['durable', 'durabilite', 'environnement', 'ecologique', 'sustainable', 'sustainability', 'environment', 'green', 'climat', 'climate'] },
  { icon: 'trending-up', keywords: ['croissance', 'hausse', 'progression', 'adoption', 'augmentation', 'growth', 'increase', 'adoption'] },
  { icon: 'trending-down', keywords: ['baisse', 'diminution', 'recul', 'decline', 'decrease', 'reduction'] },
  { icon: 'euro', keywords: ['euro', '€', 'chiffre d\'affaires', 'ca ', 'revenu', 'benefice', 'marge'] },
  { icon: 'dollar-sign', keywords: ['dollar', '$', 'revenue', 'profit'] },
  { icon: 'coins', keywords: ['cout', 'depense', 'budget', 'economie', 'cost', 'expense', 'saving'] },
  { icon: 'users', keywords: ['client', 'utilisateur', 'employe', 'effectif', 'equipe', 'user', 'customer', 'staff', 'team', 'personnel'] },
  { icon: 'alert-triangle', keywords: ['risque', 'alerte', 'incident', 'risk', 'warning', 'danger'] },
  { icon: 'clock', keywords: ['delai', 'duree', 'temps', 'heure', 'time', 'duration'] },
  { icon: 'target', keywords: ['objectif', 'cible', 'target', 'goal'] },
  { icon: 'award', keywords: ['satisfaction', 'qualite', 'excellence', 'quality', 'award'] },
  { icon: 'factory', keywords: ['production', 'usine', 'fabrication', 'manufacturing', 'industrie'] },
  { icon: 'heart-pulse', keywords: ['sante', 'medical', 'health', 'patient'] },
  { icon: 'graduation-cap', keywords: ['formation', 'education', 'etudiant', 'ecole', 'apprentissage', 'training', 'student'] },
  { icon: 'globe', keywords: ['international', 'mondial', 'global', 'pays', 'export'] },
  { icon: 'shield-check', keywords: ['securite', 'conformite', 'security', 'compliance', 'protection'] },
  { icon: 'database', keywords: ['donnee', 'data', 'volume'] },
  { icon: 'zap', keywords: ['performance', 'efficacite', 'rapidite', 'vitesse', 'speed', 'efficiency', 'electricite', 'electricity'] },
  { icon: 'rocket', keywords: ['lancement', 'innovation', 'launch'] },
  { icon: 'shopping-cart', keywords: ['vente', 'commande', 'panier', 'sale', 'order'] },
  { icon: 'briefcase', keywords: ['projet', 'contrat', 'business', 'project', 'contract'] },
  { icon: 'percent', keywords: ['taux', 'pourcentage', 'rate', 'ratio'] }
];
function inferIconFromText(text: string): string | null {
  const normalized = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  for (const rule of ICON_KEYWORD_RULES) {
    if (rule.keywords.some((k) => normalized.includes(k))) return rule.icon;
  }
  return null;
}

// 2026-08-19, full Chromium rebuild (see buildSlideHtml's own doc comment):
// icons are now inline SVG straight in the slide HTML (iconSvgInner), the
// same way PDF already does it -- no more pre-rendering every icon to a
// standalone PNG file just so python-pptx's add_picture had something to
// embed. The ONE thing that genuinely still needs resolving before HTML
// can reference it is a user-supplied backgroundImage PATH -- deliberately
// NOT sourced from the web (fetching/embedding arbitrary web images has
// real licensing/quality-control problems this app has no way to check),
// so it only accepts a path to a file the user already has on their own
// PC, resolved via the same read-oriented lookup as read_file/extract_
// text_from_image (checks the workspace first, then Ruche).
async function resolveSlideBackgroundImages(slides: unknown[], workspaceDir: string): Promise<void> {
  for (const raw of slides) {
    const slide = raw as Record<string, unknown>;
    if (typeof slide.backgroundImage === 'string' && slide.backgroundImage) {
      const resolved = resolveExistingFileForRead(workspaceDir, slide.backgroundImage);
      const exists = await fs.access(resolved).then(() => true).catch(() => false);
      if (exists) {
        slide.backgroundImagePath = resolved;
      }
    }
  }
}

// Bug found live 2026-08-14 alongside the one above, same DB-confirmed
// failed call: a rejected execAsync (the Python script exited non-zero)
// carries the actual useful detail on the error object's own `.stdout`/
// `.stderr` -- e.message is just "Command failed: python ...", the generic
// wrapper text, nothing about WHY. A few call sites here had no try/catch
// around execAsync at all, so that exception fell through to runTool's
// outer catch (agent/tools.ts), which only ever reads e.message -- the
// model (and the person reading its reply) saw "Error: Command failed:
// python ..." with zero indication of the real Python exception, exactly
// what showed up as "j'ai rencontré une erreur technique" with no way to
// tell what actually went wrong.
function formatExecError(e: unknown): string {
  const err = e as { stdout?: string; stderr?: string; message?: string };
  const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
  return detail || (e instanceof Error ? e.message : String(e));
}

function formatExcelCellValue(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const v = value as unknown as Record<string, unknown>;
    if (Array.isArray((v as { richText?: unknown }).richText)) {
      return ((v as { richText: Array<{ text?: string }> }).richText).map((t) => t.text ?? '').join('');
    }
    if ('formula' in v) {
      const result = 'result' in v ? ` (=${String((v as { result?: unknown }).result)})` : '';
      return `=${String((v as { formula: unknown }).formula)}${result}`;
    }
    if ('text' in v) return String((v as { text: unknown }).text);
    if ('error' in v) return `#ERROR: ${String((v as { error: unknown }).error)}`;
    return JSON.stringify(v);
  }
  return String(value);
}


export async function readExcel(filePath: string, sheetName?: string): Promise<string> {
  const scriptPath = path.join(path.dirname(filePath), 'read_excel.py');
  const pyScript = `
import sys
import openpyxl

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}', data_only=True)
        sheet_names = wb.sheetnames
        if len(sheet_names) == 0:
            print(f"'{filePath}' has no sheets.")
            sys.exit(0)
            
        target = '${sheetName || ''}'
        if target and target not in sheet_names:
            print(f"No sheet named '{target}' in this workbook. Sheets: {', '.join(sheet_names)}.")
            sys.exit(0)
            
        sheet = wb[target] if target else wb.active
        print(f"Sheets: {', '.join(sheet_names)} (showing '{sheet.title}')")
        
        lines_printed = 0
        for row in sheet.iter_rows():
            cells = []
            for cell in row:
                if cell.value is not None:
                    cells.append(f"{cell.coordinate}={cell.value}")
            if cells:
                print(', '.join(cells))
                lines_printed += 1
                
        if lines_printed == 0:
            print("(empty sheet)")
            
    except Exception as e:
        print(f"Can't read Excel file: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(()=>{});
    return stdout.trim();
  } catch (e) {
    await fs.unlink(scriptPath).catch(()=>{});
    return `Error executing read_excel script: ${formatExecError(e)}`;
  }
}

// Real gap found in a competitive review (OfficeCLI has a native formula
// engine that evaluates on write): write_excel only ever writes a formula's
// TEXT (openpyxl doesn't compute anything) -- there was previously no way
// for the calling agent to know a just-written formula's actual computed
// result without a real spreadsheet app opening the file first. Uses the
// `formulas` pure-Python package (no Excel/LibreOffice needed) to actually
// evaluate -- verified live against a real workbook with SUM/AVERAGE/cell-
// reference formulas, correct results. Deliberately only reports cells
// openpyxl itself identifies as real formulas (data_type == 'f'), not every
// literal value too -- the caller already knows the literals it wrote.
export async function evaluateExcelFormulas(filePath: string, sheetName?: string, cells?: string[]): Promise<string> {
  const scriptPath = path.join(path.dirname(filePath), 'eval_formulas.py');
  const cellsPy = cells && cells.length > 0 ? `[${cells.map((c) => `'${c.toUpperCase()}'`).join(', ')}]` : '[]';
  const pyScript = `
import sys, re
import openpyxl

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}', data_only=False)
    except Exception as e:
        print(f"Can't open workbook: {e}")
        sys.exit(1)

    target_sheet = ${sheetName ? `'${sheetName}'` : 'None'}
    if target_sheet and target_sheet not in wb.sheetnames:
        print(f"No sheet named '{target_sheet}' in this workbook. Sheets: {', '.join(wb.sheetnames)}.")
        sys.exit(0)
    sheets = [wb[target_sheet]] if target_sheet else wb.worksheets

    requested = ${cellsPy}
    formula_cells = {}
    for sheet in sheets:
        for row in sheet.iter_rows():
            for cell in row:
                if cell.data_type == 'f':
                    if requested and cell.coordinate not in requested:
                        continue
                    formula_cells[(sheet.title, cell.coordinate)] = str(cell.value)

    if not formula_cells:
        print("No formula cells found" + (f" matching {requested}" if requested else "") + " in this workbook.")
        return

    try:
        import formulas
        xl = formulas.ExcelModel().loads(r'${filePath}').finish()
        sol = xl.calculate()
    except Exception as e:
        print(f"Found {len(formula_cells)} formula cell(s) but could not evaluate them: {e}")
        sys.exit(1)

    key_re = re.compile(r"^'\\[.*?\\](.*?)'!([A-Z]+\\d+)$")
    computed = {}
    for key, val in sol.items():
        m = key_re.match(key)
        if not m:
            continue
        sheet_name, addr = m.group(1), m.group(2)
        v = val.value
        try:
            while hasattr(v, 'shape'):
                v = v.item() if v.shape == () else v[0][0]
        except Exception:
            pass
        computed[(sheet_name.upper(), addr)] = v

    for (sheet_title, addr), formula_text in sorted(formula_cells.items()):
        value = computed.get((sheet_title.upper(), addr), '(could not evaluate)')
        print(f"{sheet_title}!{addr} {formula_text} = {value}")

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    return stdout.trim();
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing evaluate_excel_formulas script: ${formatExecError(e)}`;
  }
}

// Real gap found in the same competitive review: OfficeCLI can render an
// EXISTING, arbitrary .docx/.xlsx/.pptx to an image for a quick look --
// this agent's own HTML->PNG pipeline (buildSlideHtml/renderSlidesToImages)
// only ever runs on content THIS agent is generating from its own known
// structure, not an arbitrary pre-existing file whose internal layout is
// unknown. Reusing LibreOffice headless conversion instead (the same
// approach real tools in this space use, e.g. Collabora/Gotenberg) --
// already installed on this dev machine (confirmed: C:\Program Files\
// LibreOffice\program\soffice.exe) but genuinely optional: gracefully
// degrades with a clear message if it's missing, same pattern already used
// for ffmpeg in voice/routes.ts, rather than a hard requirement. Verified
// live: LibreOffice's own --convert-to png only ever rasterizes the FIRST
// page/slide (a real, documented LibreOffice behavior, not a bug here) --
// stated explicitly rather than silently only covering part of the file.
function findLibreOffice(): string | null {
  const candidates = [
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'
  ];
  for (const c of candidates) {
    if (fsSync.existsSync(c)) return c;
  }
  return null;
}

export async function previewOfficeFile(filePath: string, workspaceDir: string): Promise<string> {
  const soffice = findLibreOffice();
  if (!soffice) {
    return (
      'Error: LibreOffice is not installed on this machine -- previewing an existing Office file as an image ' +
      'requires it (rendering .docx/.xlsx/.pptx accurately needs a real layout engine, not a from-scratch ' +
      'reimplementation). Install LibreOffice (free) to enable this, or open the file directly to view it.'
    );
  }
  try {
    await fs.access(filePath);
  } catch {
    return `Error: file not found -- ${filePath}`;
  }
  const outDir = path.join(workspaceDir, 'office_previews');
  await fs.mkdir(outDir, { recursive: true });
  const baseName = path.parse(filePath).name;
  const expectedPng = path.join(outDir, `${baseName}.png`);
  await fs.unlink(expectedPng).catch(() => {});
  try {
    await execAsync(`"${soffice}" --headless --convert-to png --outdir "${outDir}" "${filePath}"`, { timeout: 60_000 });
  } catch (e) {
    return `Error converting file to an image: ${formatExecError(e)}`;
  }
  try {
    await fs.access(expectedPng);
  } catch {
    return `Error: LibreOffice ran but did not produce an image -- the file format may not be supported for preview.`;
  }
  return `Preview image saved: ${expectedPng} (first page/slide only -- LibreOffice's own conversion only rasterizes one page per call).`;
}

export function coerceExcelValue(raw: string): ExcelJS.CellValue {
  if (raw.startsWith('=')) return { formula: raw.slice(1) } as unknown as ExcelJS.CellValue;
  if (raw.trim() !== '' && /^-?\d+(\.\d+)?$/.test(raw.trim())) return Number(raw);
  if (raw === 'TRUE') return true;
  if (raw === 'FALSE') return false;
  return raw;
}


export interface ExcelCellStyle {
  bold?: boolean;
  italic?: boolean;
  fontColor?: string;
  backgroundColor?: string;
  numberFormat?: string;
  align?: 'left' | 'center' | 'right';
}

// Explicit request 2026-08-14 ("si l'utilisateur a déjà un style ... on
// garde son style, si c'est une création ... on lui donne un doc
// présentable, si il a précisé on fait comme il demande"): three-tier
// formatting behavior, in priority order --
//  1. An explicit `style` on a cell always wins, whether the sheet is new
//     or being modified.
//  2. A genuinely NEW sheet (the file didn't exist, or this specific sheet
//     didn't exist in it yet -- checked here, not just file-level, so
//     adding a fresh sheet to an existing workbook still gets sensible
//     defaults) gets presentable defaults with no user input needed: row 1
//     bold (the common "header row" assumption) and auto-fit column widths
//     from the content actually written.
//  3. Modifying an EXISTING sheet applies neither of the above unless
//     explicitly requested -- openpyxl only touches what this script sets,
//     never resets a cell's existing font/fill just because a new value was
//     written into it, so whatever the user already had stays untouched by
//     default.
export async function writeExcel(
  filePath: string,
  sheetName: string | undefined,
  cells: Array<{ address: string; value: any; style?: ExcelCellStyle }>,
  options?: {
    columnWidths?: Record<string, number>;
    autoFitColumns?: boolean;
    theme?: DocumentTheme;
    title?: string;
    kpis?: Array<{ value?: string; label?: string; icon?: string }>;
  }
): Promise<string> {
  if (!cells.length) return 'No cells given to write -- nothing to do.';
  const { existed, backupPath } = await checkpointExistingFile(filePath);

  const theme = resolveTheme(options?.theme);
  const palette = DOCUMENT_THEME_PALETTES[theme];
  const templatePath = excelTemplatePath(theme);
  const cellsJsonLiteral = toPythonJsonLiteral(cells);
  const columnWidthsJsonLiteral = toPythonJsonLiteral(options?.columnWidths ?? {});
  const autoFitParam = options?.autoFitColumns === false ? 'False' : options?.autoFitColumns === true ? 'True' : 'None';
  const titleLiteral = toPythonJsonLiteral(options?.title ?? '');
  // Explicit user request 2026-08-18 ("il faut que ce soit un vrai tableau
  // de bord pro"): write_excel's own equivalent of Word/PDF/PowerPoint's
  // `stats` sections -- a row of big-number KPI tiles, same theme color
  // rotation (STAT_CARD_COLORS below), so a spreadsheet can read as an
  // actual dashboard instead of only ever being a styled data grid.
  const kpisList = (options?.kpis ?? []).filter((k) => k && (k.value || k.label));
  // Explicit user request 2026-08-19 ("excel ça doit être simple efficace
  // et pro, pas besoin d'icône"): a prior round added icon badges to KPI
  // tiles, reasoning an icon-less tile looked unfinished -- reverted
  // outright on direct instruction. Excel's own "professional" identity is
  // a clean, readable data grid (header banner, zebra striping, thin
  // borders, real number formats) -- not a decorated dashboard widget.
  const kpisJsonLiteral = toPythonJsonLiteral(kpisList);

  const scriptPath = path.join(path.dirname(filePath), 'write_excel.py');
  const pyScript = `
import sys
import json
import base64
import os
import re
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

# "Pro" default look, researched against how real Excel dashboards are
# styled (Format-as-Table headers, thin borders, hidden gridlines, a frozen
# header row) rather than guessed -- explicit user request: "il faut que ça
# soit joli pro et impeccable". A colored header (not just bold) and thin
# borders around anything styled are the two changes that actually read as
# "designed" instead of "default spreadsheet"; hiding gridlines + freezing
# row 1 are the other two near-universal conventions in finished reports.
# Template-based since 2026-08-17 (see DOCUMENT_THEME_PALETTES's doc comment,
# office/tools.ts) -- these colors/font come from whichever of the 3 named
# themes was requested (same palette Word/PowerPoint/PDF draw from), and a
# brand-new workbook loads one of 3 real template files (templates/excel/
# <theme>.xlsx, hidden gridlines + wider starting columns already baked in)
# instead of openpyxl's bare Workbook() -- modest compared to the Word/
# PowerPoint templates, deliberately: a spreadsheet has no fixed structure
# to pre-style the way a document's named styles or a deck's slide theme
# can (openpyxl's built-in "Normal" named style can be reassigned a Font()
# without error, but confirmed live it silently has no effect on how new
# cells actually render -- not a reliable place to carry a default font, so
# BODY_FONT is applied explicitly per styled cell below instead).
BODY_FONT = '${palette.bodyFont}'
HEADER_FILL = PatternFill(start_color='${palette.accent}', end_color='${palette.accent}', fill_type='solid')
ZEBRA_FILL = PatternFill(start_color='${palette.zebra}', end_color='${palette.zebra}', fill_type='solid')
TOTAL_ROW_FILL = PatternFill(start_color='${palette.totalRow}', end_color='${palette.totalRow}', fill_type='solid')
STAT_CARD_COLORS = ${JSON.stringify(palette.statColors)}
THIN_BORDER = Border(
    left=Side(style='thin', color='D9D9D9'),
    right=Side(style='thin', color='D9D9D9'),
    top=Side(style='thin', color='D9D9D9'),
    bottom=Side(style='thin', color='D9D9D9')
)

def main():
    try:
        file_is_new = not os.path.exists(r'${filePath}')
        if file_is_new:
            wb = openpyxl.load_workbook(r'${templatePath}')
        else:
            wb = openpyxl.load_workbook(r'${filePath}')

        target = '${sheetName || ''}'
        if file_is_new:
            # A brand-new workbook already has ONE default sheet ("Sheet")
            # -- bug found live: naming a sheet on a new file used to CREATE
            # an additional one via create_sheet(), leaving that default
            # "Sheet" behind, empty, as the first (active) tab -- opening
            # the file could land on a blank sheet before the real data.
            # Renaming the existing default sheet instead of adding a new
            # one avoids the orphan entirely.
            sheet = wb.active
            if target:
                sheet.title = target
            sheet_is_new = True
        elif target:
            sheet_is_new = target not in wb.sheetnames
            sheet = wb[target] if not sheet_is_new else wb.create_sheet(target)
        else:
            sheet_is_new = False
            sheet = wb.active

        apply_defaults = file_is_new or sheet_is_new
        auto_fit = ${autoFitParam}
        if auto_fit is None:
            auto_fit = apply_defaults

        cells_data = ${cellsJsonLiteral}
        title_text = ${titleLiteral}
        kpis = ${kpisJsonLiteral}

        # Explicit user request ("excel non pas acceptable", "quasiment
        # vide") -- give write_excel the same real title banner Word/PDF/
        # PowerPoint already have, instead of a bare data grid being the
        # whole file. Only for a brand-new file/sheet (apply_defaults) --
        # shifts every cell address the caller gave down BEFORE anything
        # else in this script looks at row numbers (header/total detection,
        # the native Table range, zebra banding), so all of that keeps
        # working unchanged against the shifted coordinate space -- simpler
        # and safer than openpyxl's own insert_rows(), which has real,
        # documented gaps around tables/merged cells/conditional formatting
        # that don't apply here since nothing has been written yet when
        # this runs.
        # Extended 2026-08-18 (explicit request: "il faut que ce soit un
        # vrai tableau de bord pro") for a KPI band -- same idea as the
        # title banner, but 2 extra rows (a big-number row + a label row,
        # mirroring Word/PDF/PowerPoint's own stat cards) instead of 1.
        # Delta is now computed once and threaded through every shift call
        # instead of each closure defaulting to a hardcoded 1, so the
        # banner-only, KPI-only, and banner+KPI cases all shift correctly
        # by however many header rows are actually being inserted.
        shift_delta = (1 if title_text else 0) + (2 if kpis else 0)
        if shift_delta and apply_defaults:
            def shift_row(addr):
                i = 0
                while i < len(addr) and addr[i].isalpha():
                    i += 1
                return f'{addr[:i]}{int(addr[i:]) + shift_delta}'
            # Bug found live (real screenshot: a "=B2*C2"-style formula
            # cell showed #VALUE! after the shift) -- shifting only the
            # cell's OWN address (where the formula gets WRITTEN) while
            # leaving the formula's own TEXT untouched breaks it: the
            # formula still says "B2" literally, but the real data that
            # used to be at B2 also moved to B3 along with everything
            # else on the sheet, so the untouched formula now points at
            # the header row instead. Since the WHOLE sheet shifts down
            # uniformly, every row number inside a formula string needs
            # the same shift, not just the address the value is stored at
            # -- including ones with a $ absolute-row anchor (the data
            # those anchors pointed at moved too, so the anchor must move
            # with it to still point at the same logical cell).
            def shift_formula_rows(formula):
                return re.sub(r'([A-Z]{1,3}\\$?)(\\d+)', lambda m: f'{m.group(1)}{int(m.group(2)) + shift_delta}', formula)
            def shift_cell(c):
                val = c.get('value')
                if isinstance(val, dict) and 'formula' in val:
                    val = {**val, 'formula': shift_formula_rows(val['formula'])}
                return {**c, 'address': shift_row(c['address']), 'value': val}
            cells_data = [shift_cell(c) for c in cells_data]

        column_widths = ${columnWidthsJsonLiteral}
        col_max_len = {}
        default_data_rows = []  # (row_number, cell) for zebra striping below
        total_row_cells = {}  # row_number -> list of cells, for TOTAL-row shading

        # Pre-pass: find which row numbers are "total" rows (a cell whose
        # text starts with "total") BEFORE deciding where each individual
        # cell in that row lands -- a formula cell like "=SUM(B2:B5)" sits
        # in the same row as its "TOTAL" label but is never a string
        # starting with "total" itself, so without this pre-pass only the
        # label cell got shaded and the actual total VALUE next to it
        # didn't, leaving a half-shaded row.
        total_rows = set()
        for c in cells_data:
            v = c.get('value')
            if isinstance(v, str) and v.strip().lower().startswith('total'):
                addr = c.get('address', '')
                digits = ''.join(ch for ch in addr if ch.isdigit())
                if digits:
                    total_rows.add(int(digits))

        # Bug found live 2026-08-14, DB-confirmed: a real file had its TITLE
        # on row 1 and its REAL column headers on row 3 (after a blank row
        # 2, a very common layout) -- the old row-1-only heuristic gave row
        # 1 the navy treatment but left row 3's own header cells (each
        # explicitly bold, no color) with no fill at all, mistaken for
        # plain data. A row where 2+ cells are explicitly bold with no
        # color is a strong, cheap signal that the model meant it as a
        # header/section-title row, not incidental emphasis on one cell --
        # applied wherever that row happens to sit, not just row 1.
        header_rows = set()
        row_bold_counts = {}
        for c in cells_data:
            style = c.get('style')
            if style and style.get('bold') is True and not (style.get('backgroundColor') or style.get('fontColor')):
                addr = c.get('address', '')
                digits = ''.join(ch for ch in addr if ch.isdigit())
                if digits:
                    r = int(digits)
                    row_bold_counts[r] = row_bold_counts.get(r, 0) + 1
        for r, count in row_bold_counts.items():
            if count >= 2 and r not in total_rows:
                header_rows.add(r)

        # Native Excel Table (Insert > Table's real feature -- filter
        # buttons, a real header row, banding driven by the WORKBOOK'S OWN
        # theme accent1, baked into the template at build time) instead of
        # manually painting every header/zebra cell by hand -- the same
        # "let the file's native styling mechanism do the work" shift the
        # Word/PowerPoint engines already went through. Only attempted for
        # a clean, gap-free rectangular write starting exactly at a
        # detected header row with a non-blank cell in every column
        # (Excel Tables require unique non-blank headers) -- any scattered
        # or irregular write (a lone KPI cell, a title several rows above
        # the real header) falls through to the manual per-cell painting
        # below completely unchanged.
        table_created = False
        table_row_range = None
        if apply_defaults:
            rows_by_col = {}
            header_values = {}
            for c in cells_data:
                addr = c.get('address', '')
                col_letter = ''.join(ch for ch in addr if ch.isalpha())
                row_digits = ''.join(ch for ch in addr if ch.isdigit())
                if col_letter and row_digits:
                    rows_by_col.setdefault(col_letter, set()).add(int(row_digits))
                    header_values[addr] = c.get('value')
            if rows_by_col:
                all_rows = set()
                for rows in rows_by_col.values():
                    all_rows |= rows
                min_row, max_row = min(all_rows), max(all_rows)
                cols_sorted = sorted(rows_by_col.keys(), key=lambda cl: openpyxl.utils.column_index_from_string(cl))
                expected_rows = set(range(min_row, max_row + 1))
                is_dense = all(rows_by_col[cl] == expected_rows for cl in cols_sorted)
                header_candidates = header_rows | {1}
                header_nonblank = is_dense and all(
                    str(header_values.get(f'{cl}{min_row}', '')).strip() for cl in cols_sorted
                )
                if is_dense and max_row > min_row and min_row in header_candidates and header_nonblank:
                    first_col, last_col = cols_sorted[0], cols_sorted[-1]
                    # 2026-08-20, real transcript: a multi-sheet workbook
                    # (Control Panel, Data Engine, ...) failed EVERY single
                    # write_excel call past the first sheet with "Table
                    # with name Table1 already exists" -- confirmed live,
                    # 8 identical failures plus 2 undo_last_change resets
                    # in the real transcript before the user had to
                    # interrupt. Root cause: a Table's displayName must be
                    # unique across the WHOLE WORKBOOK in real Excel/OOXML
                    # (openpyxl enforces this on save), but this only
                    # checked sheet.tables -- the CURRENT sheet's own
                    # table names, always empty on a brand-new sheet, so
                    # "Table1" looked free every single time regardless of
                    # what earlier sheets in the SAME call already used.
                    existing_names = set()
                    for _ws in wb.worksheets:
                        existing_names |= set(_ws.tables.keys())
                    table_name = 'Table1'
                    n = 1
                    while table_name in existing_names:
                        n += 1
                        table_name = f'Table{n}'
                    pending_table = Table(displayName=table_name, ref=f'{first_col}{min_row}:{last_col}{max_row}')
                    pending_table.tableStyleInfo = TableStyleInfo(
                        name='TableStyleMedium2', showRowStripes=True,
                        showFirstColumn=False, showLastColumn=False, showColumnStripes=False
                    )
                    table_created = True
                    table_row_range = (min_row, max_row)

        for c in cells_data:
            addr = c.get('address')
            val = c.get('value')
            style = c.get('style')
            row_digits = ''.join(ch for ch in addr if ch.isdigit())
            row_num = int(row_digits) if row_digits else None

            if isinstance(val, dict) and 'formula' in val:
                sheet[addr] = "=" + val['formula']
            else:
                sheet[addr] = val

            cell = sheet[addr]

            # Bug found live 2026-08-14, DB-confirmed against a real file: a
            # real-world header row styled by the model with ONLY
            # {bold: true} (no color at all) took the old "if style:"
            # branch and got EXACTLY that -- bold, no fill, no border --
            # completely opting out of the presentable-default header/total/
            # zebra treatment below, even though the model never asked for
            # plain black-on-white, just for emphasis. That old branch also
            # only ever auto-detected a header on physical row 1, missing
            # the very common "title on row 1, real column headers further
            # down after a blank row" layout used in that same file.
            # Fixed: an EXPLICIT color (backgroundColor/fontColor) is the
            # only thing that fully opts a cell out of the default color
            # scheme -- bold/italic/numberFormat/align alone are treated as
            # emphasis hints layered ON somewhere in the exact same header/
            # total/zebra routing every plain cell goes through, not a
            # reason to skip it.
            has_explicit_color = bool(style) and (style.get('backgroundColor') or style.get('fontColor'))
            explicit_bold = style.get('bold') if style else None
            explicit_italic = style.get('italic') if style else None

            if has_explicit_color:
                current_font = cell.font
                cell.font = Font(
                    bold=style.get('bold', current_font.bold if current_font else False),
                    italic=style.get('italic', current_font.italic if current_font else False),
                    color=(style.get('fontColor') or '').replace('#', '') or (current_font.color if current_font else None)
                )
                if style.get('backgroundColor'):
                    bg = style['backgroundColor'].replace('#', '')
                    cell.fill = PatternFill(start_color=bg, end_color=bg, fill_type='solid')
                cell.border = THIN_BORDER
            elif apply_defaults and addr[0].isalpha():
                # Presentable-by-default: row 1 (title or header) and any
                # "total"-labeled row get the same navy/white banner or gray
                # total treatment regardless of whether the model asked for
                # bold itself -- only an explicit color (handled above) ever
                # overrides this. Applied even when a native Table (below)
                # also covers this range -- confirmed live that LibreOffice
                # does not render an Excel Table's built-in visual style
                # (TableStyleMedium2 etc) at all in PDF export, only the
                # underlying structure (filters, named range), so the
                # native table's OWN banding/header fill cannot be trusted
                # as the only source of visual styling without a way to
                # confirm it in real Excel. Painting explicitly here as
                # well guarantees a correct look regardless of viewer.
                if row_num == 1 or row_num in header_rows:
                    cell.font = Font(name=BODY_FONT, bold=True, color='FFFFFF')
                    cell.fill = HEADER_FILL
                    cell.border = THIN_BORDER
                elif row_num is not None:
                    cell.border = THIN_BORDER
                    cell.font = Font(name=BODY_FONT)
                    if row_num in total_rows:
                        total_row_cells.setdefault(row_num, []).append(cell)
                    else:
                        default_data_rows.append((row_num, cell))
                        if explicit_bold is not None or explicit_italic is not None:
                            cell.font = Font(
                                name=BODY_FONT,
                                bold=explicit_bold if explicit_bold is not None else cell.font.bold,
                                italic=explicit_italic if explicit_italic is not None else cell.font.italic
                            )

            if style and style.get('numberFormat'):
                cell.number_format = style['numberFormat']
            elif apply_defaults and row_num is not None and row_num != 1 and row_num not in header_rows and isinstance(val, (int, float)) and not isinstance(val, bool):
                # Real user test looked like a plain unformatted grid
                # ("plus d'effort" on Excel) -- "1570" reading as "1 570"
                # is a safe, universal default for a finished-looking
                # sheet, unlike guessing currency/percent from column
                # context, which risks being outright wrong. bool is
                # explicitly excluded since Python's bool is technically
                # an int subclass (isinstance(True, int) is True) and a
                # TRUE/FALSE cell should never get thousands-separator
                # formatting.
                cell.number_format = '#,##0'
            elif (
                apply_defaults and row_num is not None and row_num != 1 and row_num not in header_rows
                and isinstance(val, dict) and 'formula' in val
            ):
                # Real user complaint 2026-08-19 ("on arrondit, pas trop de
                # chiffres après la virgule"): a FORMULA cell (val is a dict,
                # never caught by the literal-number branch just above) got
                # NO default number format at all -- a division-based growth-
                # rate formula rendered as "0,24210526316" instead of a
                # clean percentage. A formula's own text is a real, cheap
                # signal for what kind of result it produces: one built
                # around division ("/") is almost always a ratio/percentage
                # (growth rate, margin, share of total) and reads far better
                # as one; anything else (SUM/AVERAGE/etc.) still gets capped
                # to 2 decimals instead of showing full floating-point
                # precision.
                formula_text = str(val.get('formula', ''))
                cell.number_format = '0.0%' if '/' in formula_text else '#,##0.00'
            if style and style.get('align'):
                cell.alignment = Alignment(horizontal=style['align'])

            if auto_fit:
                col_letter = ''.join(ch for ch in addr if ch.isalpha())
                # 2026-08-20, real screenshot: a formula cell's own SOURCE
                # TEXT (e.g. a SUMIFS formula over 100 characters long) was
                # being measured as if it were the DISPLAYED text -- a
                # formula shows its computed RESULT (a number/percentage,
                # rarely more than ~12 characters), never its source code,
                # so this produced grotesquely oversized columns (111/168
                # characters wide, confirmed live in the real file) next to
                # a normal-width label column right beside them. A formula
                # cell now contributes a small fixed estimate (12 chars --
                # enough for "1 234 567,89" or "99,9%") instead of its own
                # formula length.
                text_len = 12 if isinstance(val, dict) and 'formula' in val else len(str(val))
                col_max_len[col_letter] = max(col_max_len.get(col_letter, 0), text_len)

        for col_letter, max_len in col_max_len.items():
            sheet.column_dimensions[col_letter].width = max_len + 2

        for col_letter, width in column_widths.items():
            sheet.column_dimensions[col_letter].width = width

        if table_created:
            sheet.add_table(pending_table)

        if apply_defaults and default_data_rows:
            # Zebra striping (explicit request: "il faut que ça soit joli
            # pro et impeccable", researched: alternating row shading is a
            # standard convention for finished Excel reports/tables) --
            # banded by row PARITY relative to the smallest defaulted data
            # row seen, not by absolute row number, so the very first data
            # row (right under the header) always starts on the same band
            # regardless of which row it happens to sit at.
            min_row = min(r for r, _ in default_data_rows)
            for row_num, cell in default_data_rows:
                if (row_num - min_row) % 2 == 1:
                    cell.fill = ZEBRA_FILL

        if apply_defaults and total_row_cells:
            # A row whose label starts with "total" (case-insensitive, e.g.
            # "TOTAL", "Total annuel") reads as a real total/summary line
            # when it's visually set apart -- bold + a distinct gray fill,
            # not just more of the same banding.
            for row_num, cells in total_row_cells.items():
                for cell in cells:
                    current_font = cell.font
                    cell.font = Font(name=BODY_FONT, bold=True, color=current_font.color if current_font else None)
                    cell.fill = TOTAL_ROW_FILL

        if (title_text or kpis) and apply_defaults:
            all_cols = set()
            for c in cells_data:
                addr = c.get('address', '')
                col_letter = ''.join(ch for ch in addr if ch.isalpha())
                if col_letter:
                    all_cols.add(openpyxl.utils.column_index_from_string(col_letter))
            last_col = max(all_cols) if all_cols else 1

            # Real bug found live (real screenshot: "547 k€" rendered as
            # "47 k€", the title itself cut off mid-word) -- the auto-fit
            # column widths computed earlier only ever look at the DATA
            # cells' own text, with no idea a banner/KPI band sharing those
            # same columns needs to be wider still. Widened below, per
            # column, to whatever the banner/KPI text actually sitting in
            # it needs -- but only for columns nobody explicitly sized via
            # column_widths (checked every time), so an explicit width from
            # the caller still always wins, same "explicit beats automatic"
            # rule as everywhere else in this script.
            explicit_cols = set(column_widths.keys())
            def widen_for_text(start_col, end_col, text):
                needed = (len(text) + 3) / (end_col - start_col + 1)
                for col_idx in range(start_col, end_col + 1):
                    cl = openpyxl.utils.get_column_letter(col_idx)
                    if cl in explicit_cols:
                        continue
                    current = sheet.column_dimensions[cl].width or 8.43
                    sheet.column_dimensions[cl].width = max(current, needed)

            if title_text:
                sheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last_col)
                sheet.row_dimensions[1].height = 28
                banner_cell = sheet.cell(row=1, column=1)
                banner_cell.value = title_text
                banner_cell.font = Font(name=BODY_FONT, bold=True, size=14, color='FFFFFF')
                banner_cell.fill = HEADER_FILL
                banner_cell.alignment = Alignment(horizontal='left', vertical='center', indent=1)
                widen_for_text(1, last_col, title_text)

            # Real "tableau de bord" KPI band: a row of colored tiles (big
            # bold value + small label, 2 real rows each, same theme color
            # rotation as every other format's own stat cards) right below
            # the title banner (or at the very top if there's no title) --
            # spreads evenly across the same column width the data uses,
            # last tile absorbing any remainder column so every tile still
            # touches a real column boundary.
            if kpis:
                kpi_row0 = 2 if title_text else 1
                n = len(kpis)
                cols_each = max(1, last_col // n)
                col_cursor = 1
                sheet.row_dimensions[kpi_row0].height = 30
                sheet.row_dimensions[kpi_row0 + 1].height = 16
                for i, kpi in enumerate(kpis):
                    is_last = i == n - 1
                    # Bug found live 2026-08-19 (real crash: "3 must be
                    # greater than 4"): with MORE kpi tiles than data
                    # columns (cols_each floors to 1, col_cursor keeps
                    # advancing every tile), the last tile's start_col could
                    # end up past last_col entirely -- merge_cells then
                    # rejects a start > end range outright. Clamped so the
                    # last tile can never start past the sheet's own last
                    # column; it just shares that column with its neighbor
                    # instead of crashing, a fine degrade for the unusual
                    # "more KPIs than columns" case.
                    start_col = min(col_cursor, last_col)
                    end_col = last_col if is_last else min(last_col, col_cursor + cols_each - 1)
                    end_col = max(start_col, end_col)
                    color = STAT_CARD_COLORS[i % len(STAT_CARD_COLORS)]
                    fill = PatternFill(start_color=color, end_color=color, fill_type='solid')
                    value_text = str(kpi.get('value', ''))
                    label_text = str(kpi.get('label', ''))
                    sheet.merge_cells(start_row=kpi_row0, start_column=start_col, end_row=kpi_row0, end_column=end_col)
                    value_cell = sheet.cell(row=kpi_row0, column=start_col)
                    value_cell.value = value_text
                    value_cell.font = Font(name=BODY_FONT, bold=True, size=15, color='FFFFFF')
                    value_cell.fill = fill
                    value_cell.alignment = Alignment(horizontal='center', vertical='center')
                    sheet.merge_cells(start_row=kpi_row0 + 1, start_column=start_col, end_row=kpi_row0 + 1, end_column=end_col)
                    label_cell = sheet.cell(row=kpi_row0 + 1, column=start_col)
                    label_cell.value = label_text
                    label_cell.font = Font(name=BODY_FONT, bold=False, size=9, color='FFFFFF')
                    label_cell.fill = fill
                    label_cell.alignment = Alignment(horizontal='center', vertical='center')
                    widen_for_text(start_col, end_col, value_text if len(value_text) > len(label_text) else label_text)
                    col_cursor = end_col + 1

        if apply_defaults:
            # Two more near-universal conventions in finished/professional
            # reports (vs. a raw working sheet): no visible grid, and the
            # header row (now pushed down by however many banner/KPI rows
            # were inserted) stays on screen while scrolling.
            sheet.sheet_view.showGridLines = False
            sheet.freeze_panes = f'A{shift_delta + 2}' if shift_delta else 'A2'

        # 2026-08-19, explicit user request to research community/GitHub
        # best practice for this exact recurring EPERM problem: switched to
        # an atomic temp-file-then-replace save. wb.save() used to write
        # straight into the real filename, holding it open for however long
        # serialization/zipping takes -- AV/OneDrive/Search Indexer
        # routinely grab a scan-lock on a just-modified file, and that's
        # exactly what the NEXT tool call's checkpoint-backup step (agent/
        # tools.ts's checkpointExistingFile) kept racing against and
        # losing in real transcripts. Now wb only ever writes to a private
        # temp path, and the real filename is touched just once, via a
        # near-instant os.replace() rename -- nothing left mid-write for
        # anything else to lock. The retry/backoff loop moves to the
        # replace step itself, for the one case that's still a real lock
        # (someone has the file open in Excel right now).
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        wb.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
        # 2026-08-19, real transcript: add_excel_chart failed twice in a
        # row right after this exact write_excel call, on the same file, in
        # the same turn ("is not a valid coordinate or range") -- the model
        # has to guess the real written range from memory of its own
        # request and guessed wrong twice before succeeding. cells_data is
        # already in its final, post-shift (title/KPI banner) coordinate
        # space at this point, so its own min/max row/col IS the exact real
        # range now on disk -- printed here so the caller (office/tools.ts)
        # can hand the model ground truth instead of leaving it to
        # recompute blind.
        _written_rows = []
        _written_cols = []
        for _c in cells_data:
            _addr = _c.get('address', '')
            _col_letters = ''.join(ch for ch in _addr if ch.isalpha())
            _row_digits = ''.join(ch for ch in _addr if ch.isdigit())
            if _col_letters and _row_digits:
                _written_cols.append(openpyxl.utils.column_index_from_string(_col_letters))
                _written_rows.append(int(_row_digits))
        if _written_rows and _written_cols:
            _range_str = f"{sheet.title}!{get_column_letter(min(_written_cols))}{min(_written_rows)}:{get_column_letter(max(_written_cols))}{max(_written_rows)}"
            print(f"RANGE:{_range_str}")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  // Same "PNG only needs to exist while the script embeds it" lifecycle
  // used elsewhere in this file for temp icon assets -- once openpyxl has
  // read and embedded the bytes, the temp file/dir serve no
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(
      filePath,
      `${existed ? 'Modification' : 'Création'} de ${path.basename(filePath)} (${cells.length} cellule(s))`,
      existed,
      backupPath
    );
    // 2026-08-19: the script now prints the exact final written range
    // (post title/KPI-banner shift) -- echoed back here so the model has
    // ground truth for its NEXT call (e.g. add_excel_chart's dataRange)
    // instead of recomputing/guessing it from memory of its own request,
    // which a real transcript showed it getting wrong twice in a row.
    const rangeMatch = /^RANGE:(.+)$/m.exec(stdout);
    const rangeNote = rangeMatch ? ` Plage réellement écrite : ${rangeMatch[1].trim()} -- réutilise EXACTEMENT cette plage pour un graphique/une mise en forme sur ces mêmes données, ne la recalcule pas.` : '';
    return `${existed ? 'Updated' : 'Created'} "${filePath}" -- ${cells.length} cell(s) written.${rangeNote} ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    // Same fix as formatExecError's own doc comment: e.message alone is
    // just "Command failed: python ...", never the real Python exception --
    // this one call site had been missed when that fix was applied
    // elsewhere in this file.
    return `Error executing write_excel script: ${formatExecError(e)}`;
  }
}

// Explicit request 2026-08-14, same three-tier logic as writeExcel's own
// doc comment: this always fully regenerates the file (docx, the JS
// library used here, only ever builds a document from scratch -- it can't
// open/parse an existing one to append to, unlike python-docx, see
// appendWordDocument below for the "preserve an existing document's style"
// case). So createWordDocument only ever applies to the "new document" and
// "explicit user preference" tiers, never "modify an existing one" --
// tool-definitions.ts's own description steers the model toward
// appendWordDocument instead whenever the file already exists and the
// intent is to add to it rather than replace it.
// Presentable-by-default: docx's own built-in heading/table styles already
// look like a real Word document without any color/font specified -- style
// fields on each section are only there for when the user (or
// tool-definitions.ts's explicit-preference guidance) actually wants
// something specific, they're never required just to get a decent-looking
// result.
// Template-based since 2026-08-17 (see DOCUMENT_THEME_PALETTES's doc
// comment) -- loads one of the 3 real, pre-designed .docx templates
// (templates/word/<theme>.docx, built by template-builders/
// build_word_templates.py) via docxtpl instead of building a document from
// nothing with the docx npm library on every call. title/subtitle are
// filled via plain Jinja substitution ({{ title }}); the section list is
// built as a docxtpl "subdoc" -- a real python-docx Document object that
// SHARES the template's own style definitions (Heading 1/2/3, Normal, List
// Bullet -- confirmed live: subdoc.add_heading() picks up the template's
// own custom color/font, not python-docx's generic defaults), so every
// section is styled by the template's real theme with no per-call manual
// styling needed, same principle as append_word_document already relied on
// for "preserve an existing file's style". Per-section color/bold/italic
// overrides are still honored on top, same three-tier rule as before.
export async function createWordDocument(
  filePath: string,
  title: string,
  sections: DocSection[],
  docStyle?: WordDocStyle,
  subtitle?: string
): Promise<string> {
  const theme = resolveTheme(docStyle?.theme);
  const palette = DOCUMENT_THEME_PALETTES[theme];
  const templatePath = wordTemplatePath(theme);
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });

  // Same backstop as createPdfDocument -- see that function's own doc
  // comment for the real bug this fixes (Word's own banner has the exact
  // same "RAPPORT" eyebrow above the title, hardcoded in the template the
  // same way, so it's exposed to the identical empty/generic-title gap).
  const GENERIC_TITLE_PLACEHOLDERS = new Set(['rapport', 'report', 'document', 'présentation', 'presentation', 'titre', 'title']);
  const firstSection = sections[0];
  const looksSwappable =
    (!title.trim() || GENERIC_TITLE_PLACEHOLDERS.has(title.trim().toLowerCase())) &&
    firstSection?.type === 'heading' &&
    Boolean(firstSection.text) &&
    firstSection.text!.length > title.trim().length * 2;
  const resolvedTitle = looksSwappable ? firstSection!.text! : title;
  const resolvedSections = looksSwappable ? sections.slice(1) : sections;

  const sectionsJsonLiteral = toPythonJsonLiteral(resolvedSections);
  const titleLiteral = toPythonJsonLiteral(resolvedTitle);
  const subtitleLiteral = toPythonJsonLiteral(subtitle ?? '');
  const landscape = docStyle?.orientation === 'landscape';
  const scriptPath = path.join(path.dirname(filePath), 'create_word.py');
  const pyScript = `
import sys
import os
import json
import base64
import re
from docxtpl import DocxTemplate
from docx.shared import RGBColor, Pt, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.section import WD_ORIENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

# Real user report, real screenshot: literal "**Hydropower**" and
# "*Smart Grids*" showing up as raw text in a generated Word document --
# the office sub-agent writes markdown-style emphasis into section text
# the same way it does for PowerPoint slide content (already fixed there,
# see set_content_with_markdown), but this Word engine's paragraph/bullet
# builders below just passed the raw string straight to add_run with no
# parsing at all. Same fix, same place: split on **bold**/*italic* and
# build real runs instead of literal asterisks.
def add_markdown_runs(paragraph, text):
    parts = re.split(r'(\\*\\*.+?\\*\\*|\\*.+?\\*)', text or '')
    for part in parts:
        if not part:
            continue
        if part.startswith('**') and part.endswith('**') and len(part) > 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
        elif part.startswith('*') and part.endswith('*') and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            run.italic = True
        else:
            paragraph.add_run(part)
    return paragraph

ACCENT = '${palette.accent}'
ACCENT2 = '${palette.accent2}'
ZEBRA = '${palette.zebra}'
TOTAL_ROW = '${palette.totalRow}'
CALLOUT_BG = '${palette.calloutBg}'
CALLOUT_TEXT = '${palette.calloutText}'
STAT_CARD_COLORS = ${JSON.stringify(palette.statColors)}

def set_cell_shading(cell, hex_color):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_color.replace('#', ''))
    tcPr.append(shd)

def set_table_borders(table):
    try:
        table.style = 'Table Grid'
    except KeyError:
        pass

def apply_run_style(runs, s):
    for run in runs:
        if s.get('bold') is not None:
            run.font.bold = s.get('bold')
        if s.get('italic') is not None:
            run.font.italic = s.get('italic')
        if s.get('color'):
            run.font.color.rgb = RGBColor.from_string(s['color'].replace('#', ''))

def add_heading_safe(doc, text, level):
    p = doc.add_paragraph()
    run = p.add_run(text)
    try:
        p.style = f'Heading {level}'
    except KeyError:
        run.font.bold = True
        run.font.size = Pt(max(20 - (level - 1) * 4, 12))
    return p

def add_bullet_safe(doc, text):
    p = doc.add_paragraph()
    try:
        p.style = 'List Bullet'
        add_markdown_runs(p, text)
    except KeyError:
        p.add_run('\\u2022  ')
        add_markdown_runs(p, text)
    return p

def main():
    try:
        tpl = DocxTemplate(r'${templatePath}')
        subdoc = tpl.new_subdoc()
        sections = ${sectionsJsonLiteral}
        for s in sections:
            t = s.get('type')
            if t == 'heading':
                level = min(max(int(s.get('level', 1)), 1), 3)
                p = add_heading_safe(subdoc, s.get('text', ''), level)
                apply_run_style(p.runs, s)
            elif t == 'paragraph':
                p = subdoc.add_paragraph()
                add_markdown_runs(p, s.get('text', ''))
                apply_run_style(p.runs, s)
            elif t == 'bullets':
                for item in s.get('items', []):
                    p = add_bullet_safe(subdoc, item)
                    apply_run_style(p.runs, s)
            elif t == 'table' and s.get('rows'):
                rows = s['rows']
                table = subdoc.add_table(rows=len(rows), cols=len(rows[0]))
                set_table_borders(table)
                header_color_given = bool(s.get('headerColor'))
                header_fill = (s.get('headerColor') or ACCENT).replace('#', '')
                is_total_row = lambda row: (row[0] or '').strip().lower().startswith('total')
                for ri, row in enumerate(rows):
                    total_row = ri > 0 and is_total_row(row)
                    for ci, cell_text in enumerate(row):
                        cell = table.cell(ri, ci)
                        cell.text = str(cell_text)
                        if ri == 0:
                            set_cell_shading(cell, header_fill)
                            for para in cell.paragraphs:
                                for run in para.runs:
                                    run.font.bold = True
                                    if not header_color_given:
                                        run.font.color.rgb = RGBColor.from_string('FFFFFF')
                        elif total_row:
                            set_cell_shading(cell, TOTAL_ROW)
                            for para in cell.paragraphs:
                                for run in para.runs:
                                    run.font.bold = True
                        elif (ri - 1) % 2 == 1:
                            set_cell_shading(cell, ZEBRA)
                subdoc.add_paragraph()
            elif t == 'callout' and s.get('text'):
                table = subdoc.add_table(rows=1, cols=1)
                cell = table.cell(0, 0)
                set_cell_shading(cell, s.get('backgroundColor') or CALLOUT_BG)
                cell.text = ''
                run = cell.paragraphs[0].add_run(s['text'])
                run.font.bold = True
                run.font.color.rgb = RGBColor.from_string((s.get('textColor') or CALLOUT_TEXT).replace('#', ''))
                subdoc.add_paragraph()
            elif t == 'stats' and s.get('items'):
                items = s['items']
                table = subdoc.add_table(rows=1, cols=len(items))
                for i, stat in enumerate(items):
                    cell = table.cell(0, i)
                    # Same rainbow-stat-cards bug as PDF's own stats
                    # renderer (office/tools.ts's renderPdfBodyHtml, see
                    # its doc comment) -- the office sub-agent routinely
                    # picks its own "semantic" per-stat colors (green for
                    # a good number, amber for a time metric) whenever a
                    # color field exists at all, no matter how the
                    # prompt is worded. Ignored unconditionally: always
                    # the theme's own rotation.
                    color = STAT_CARD_COLORS[i % len(STAT_CARD_COLORS)]
                    set_cell_shading(cell, color)
                    cell.text = ''
                    p_value = cell.paragraphs[0]
                    p_value.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    run_value = p_value.add_run(str(stat.get('value', '')))
                    run_value.font.bold = True
                    run_value.font.size = Pt(16)
                    run_value.font.color.rgb = RGBColor.from_string('FFFFFF')
                    p_label = cell.add_paragraph()
                    p_label.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    run_label = p_label.add_run(str(stat.get('label', '')))
                    run_label.font.size = Pt(9)
                    run_label.font.color.rgb = RGBColor.from_string('FFFFFF')
                subdoc.add_paragraph()
            elif t == 'image' and s.get('path'):
                # 2026-08-20, explicit user request (cross-agent synergy
                # plan): the only way a Word document could show a chart/
                # infographic the Visuals sub-agent made was... it
                # couldn't, at all -- no image-embedding field existed
                # here, unlike create_powerpoint's own backgroundImage.
                # Same "silently skipped if the path doesn't exist"
                # contract that field already uses, for consistency.
                img_path = s['path']
                if os.path.exists(img_path):
                    width_in = float(s.get('width') or 5.5)
                    subdoc.add_picture(img_path, width=Inches(width_in))
                    if s.get('caption'):
                        cap = subdoc.add_paragraph()
                        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                        cap_run = cap.add_run(str(s['caption']))
                        cap_run.italic = True
                        cap_run.font.size = Pt(10)
                subdoc.add_paragraph()

        if ${landscape ? 'True' : 'False'}:
            section = tpl.docx.sections[0]
            section.orientation = WD_ORIENT.LANDSCAPE
            section.page_width, section.page_height = section.page_height, section.page_width

        tpl.render({'title': ${titleLiteral}, 'subtitle': ${subtitleLiteral}, 'body': subdoc})
        # Same atomic-save fix as writeExcel's own wb.save (temp file +
        # os.replace, 2026-08-19) -- see its doc comment.
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        tpl.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `${existed ? 'Régénération' : 'Création'} de ${path.basename(filePath)} (thème ${theme})`, existed, backupPath);
    return (
      `${existed ? 'Regenerated' : 'Created'} "${filePath}" using the "${theme}" template. ` +
      undoCheckpointNote(existed, backupPath)
    );
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing create_word_document script: ${formatExecError(e)}`;
  }
}

// New capability, explicit request 2026-08-14: createWordDocument above
// always rebuilds the whole file from scratch -- docx (the JS library it
// uses) can only ever author a document, it has no way to open/parse an
// existing one. That makes it fundamentally unable to do the "modifying an
// existing file preserves its style" tier of the three-tier formatting
// behavior on its own. python-docx (Python, already proven able to open an
// existing .docx via format_word above) genuinely can -- and appending new
// content with doc.add_heading()/doc.add_paragraph() on an ALREADY-OPENED
// document automatically pulls that SAME document's own Heading/Normal/List
// Bullet style definitions, not some fresh default -- so "preserve existing
// style" falls out of python-docx's own object model for free, no manual
// style-copying needed. Per-section color/bold/italic are still honored
// when given, same as createWordDocument, for the "user specified a look"
// tier.
export async function appendWordDocument(filePath: string, sections: DocSection[]): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) {
    return `Cannot append: "${filePath}" doesn't exist yet. Use create_word_document to create it first.`;
  }

  const sectionsJsonLiteral = toPythonJsonLiteral(sections);
  const statColorsLiteral = JSON.stringify(STAT_CARD_COLORS);
  const scriptPath = path.join(path.dirname(filePath), 'append_word.py');
  const pyScript = `
import sys
import os
import json
import base64
import re
from docx import Document
from docx.shared import RGBColor, Pt, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

STAT_CARD_COLORS = ${statColorsLiteral}

# Same markdown-in-Word fix as createWordDocument's own script -- see its
# doc comment for the real bug this closes.
def add_markdown_runs(paragraph, text):
    parts = re.split(r'(\\*\\*.+?\\*\\*|\\*.+?\\*)', text or '')
    for part in parts:
        if not part:
            continue
        if part.startswith('**') and part.endswith('**') and len(part) > 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
        elif part.startswith('*') and part.endswith('*') and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            run.italic = True
        else:
            paragraph.add_run(part)
    return paragraph

def apply_run_style(runs, s):
    for run in runs:
        if s.get('bold') is not None:
            run.font.bold = s.get('bold')
        if s.get('italic') is not None:
            run.font.italic = s.get('italic')
        if s.get('color'):
            run.font.color.rgb = RGBColor.from_string(s['color'].replace('#', ''))

# python-docx has no high-level "cell background color" API -- same
# w:shd/w:fill technique real Word documents (and this app's own
# createWordDocument, via docx's own 'shading' option) use under the hood.
def set_cell_shading(cell, hex_color):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_color.replace('#', ''))
    tcPr.append(shd)

# Bug found live 2026-08-14, real interoperability gap between the two doc
# engines in this codebase: a .docx built by createWordDocument (the JS docx
# library, used above) doesn't define the standard named styles Word itself
# always ships ("Heading 1", "Heading 2", "List Bullet", ...) -- confirmed
# live, doc.add_heading(level=2) on such a file throws "no style with name
# \\'Heading 2\\'" outright, crashing the whole append. python-docx-authored
# or real-Word-authored files DO have these, so this only breaks on a file
# this app itself created with its OTHER engine -- exactly the case this
# tool exists for.
#
# First fix attempt: check doc.styles for the name before calling
# add_heading/add_paragraph(style=...) -- WRONG, confirmed live: doc.styles
# also lists "latent" style names a document merely references without
# fully defining, so the membership check can say a style exists right
# before the same call throws anyway.
#
# Second fix attempt: try/except around add_paragraph(text, style=X) itself,
# falling back to manual formatting on failure -- WRONG in a worse way,
# confirmed live: python-docx's add_paragraph INSERTS the paragraph (with
# its text already in the document body) and only THEN tries to apply the
# style; when that style lookup throws, the already-inserted, unstyled
# paragraph is never rolled back -- so the except branch's fallback added a
# SECOND paragraph on top of it, leaving every heading/bullet duplicated
# (one broken, one fixed) instead of erroring cleanly.
#
# Fixed properly: create the (unstyled) paragraph first -- that step alone
# never fails -- then attempt the style assignment as its own separate,
# already-isolated step, applying manual formatting only in the except
# branch of THAT narrower call, so there is never more than one paragraph
# per section either way.
def add_heading_safe(doc, text, level):
    p = doc.add_paragraph()
    run = p.add_run(text)
    try:
        p.style = f'Heading {level}'
    except KeyError:
        run.font.bold = True
        run.font.size = Pt(max(20 - (level - 1) * 4, 12))
    return p

def add_bullet_safe(doc, text):
    p = doc.add_paragraph()
    try:
        p.style = 'List Bullet'
        add_markdown_runs(p, text)
    except KeyError:
        p.add_run('\\u2022  ')
        add_markdown_runs(p, text)
    return p

def main():
    try:
        doc = Document(r'${filePath}')
        sections = ${sectionsJsonLiteral}
        for s in sections:
            t = s.get('type')
            if t == 'heading':
                level = min(max(int(s.get('level', 1)), 1), 3)
                p = add_heading_safe(doc, s.get('text', ''), level)
                apply_run_style(p.runs, s)
            elif t == 'paragraph':
                p = doc.add_paragraph()
                add_markdown_runs(p, s.get('text', ''))
                apply_run_style(p.runs, s)
            elif t == 'bullets':
                for item in s.get('items', []):
                    p = add_bullet_safe(doc, item)
                    apply_run_style(p.runs, s)
            elif t == 'table' and s.get('rows'):
                rows = s['rows']
                table = doc.add_table(rows=len(rows), cols=len(rows[0]))
                try:
                    table.style = 'Light Grid Accent 1'
                except KeyError:
                    pass
                for ri, row in enumerate(rows):
                    for ci, cell_text in enumerate(row):
                        cell = table.cell(ri, ci)
                        cell.text = str(cell_text)
                        if ri == 0:
                            for para in cell.paragraphs:
                                for run in para.runs:
                                    run.font.bold = True
            elif t == 'callout' and s.get('text'):
                table = doc.add_table(rows=1, cols=1)
                cell = table.cell(0, 0)
                set_cell_shading(cell, s.get('backgroundColor') or 'F0F9FF')
                cell.text = ''
                run = cell.paragraphs[0].add_run(s['text'])
                run.font.bold = True
                if s.get('textColor'):
                    run.font.color.rgb = RGBColor.from_string(s['textColor'].replace('#', ''))
                doc.add_paragraph()
            elif t == 'stats' and s.get('items'):
                items = s['items']
                table = doc.add_table(rows=1, cols=len(items))
                for i, stat in enumerate(items):
                    cell = table.cell(0, i)
                    # Same rainbow-stat-cards bug as PDF's own stats
                    # renderer (office/tools.ts's renderPdfBodyHtml, see
                    # its doc comment) -- the office sub-agent routinely
                    # picks its own "semantic" per-stat colors (green for
                    # a good number, amber for a time metric) whenever a
                    # color field exists at all, no matter how the
                    # prompt is worded. Ignored unconditionally: always
                    # the theme's own rotation.
                    color = STAT_CARD_COLORS[i % len(STAT_CARD_COLORS)]
                    set_cell_shading(cell, color)
                    cell.text = ''
                    p_value = cell.paragraphs[0]
                    p_value.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    run_value = p_value.add_run(str(stat.get('value', '')))
                    run_value.font.bold = True
                    run_value.font.size = Pt(16)
                    run_value.font.color.rgb = RGBColor.from_string('FFFFFF')
                    p_label = cell.add_paragraph()
                    p_label.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    run_label = p_label.add_run(str(stat.get('label', '')))
                    run_label.font.size = Pt(9)
                    run_label.font.color.rgb = RGBColor.from_string('FFFFFF')
                doc.add_paragraph()
            elif t == 'image' and s.get('path'):
                # Same field/behavior as createWordDocument's own 'image'
                # case just above in this file -- see its doc comment.
                img_path = s['path']
                if os.path.exists(img_path):
                    width_in = float(s.get('width') or 5.5)
                    doc.add_picture(img_path, width=Inches(width_in))
                    if s.get('caption'):
                        cap = doc.add_paragraph()
                        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                        cap_run = cap.add_run(str(s['caption']))
                        cap_run.italic = True
                        cap_run.font.size = Pt(10)
                doc.add_paragraph()
        # Same atomic-save fix as writeExcel's own wb.save (temp file +
        # os.replace, 2026-08-19) -- see its doc comment.
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        doc.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `Ajout de contenu à ${path.basename(filePath)}`, existed, backupPath);
    return (
      `Added ${sections.length} section(s) to "${filePath}" -- existing content and style untouched. ` +
      undoCheckpointNote(existed, backupPath)
    );
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing append_word_document script: ${formatExecError(e)}`;
  }
}

// 2026-08-20, explicit user request: the only existing ways to change a
// Word doc after creation were "add new content at the end"
// (appendWordDocument) or "regenerate the whole file from scratch"
// (createWordDocument) -- nothing to fix ONE specific passage in place.
// Same exact-match-uniqueness contract this coding session's own Edit
// tool uses (find a target string, refuse instead of guessing if it's
// missing or ambiguous) -- familiar, predictable, and safe: never
// silently edits the wrong paragraph. Scans paragraph text (both loose
// body paragraphs and every table cell's paragraphs, since this app's own
// generated docs lean heavily on tables) rather than raw XML, so `find`
// only ever needs to match visible text, regardless of which engine
// originally created the file (this app's own createWordDocument uses the
// JS `docx` library; python-docx, used here, can open and edit either).
export async function editWordDocument(filePath: string, find: string, replace: string): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) {
    return `Cannot edit: "${filePath}" doesn't exist yet.`;
  }
  if (!find.trim()) {
    return `Refused: "find" was empty -- specify the exact existing text to replace.`;
  }

  const findLiteral = toPythonJsonLiteral(find);
  const replaceLiteral = toPythonJsonLiteral(replace);
  const scriptPath = path.join(path.dirname(filePath), 'edit_word.py');
  const pyScript = `
import sys
import os
import json
import base64
from docx import Document

FIND = ${findLiteral}
REPLACE = ${replaceLiteral}

def iter_all_paragraphs(doc):
    for p in doc.paragraphs:
        yield p
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    yield p

def main():
    try:
        doc = Document(r'${filePath}')
        matches = [p for p in iter_all_paragraphs(doc) if FIND in ''.join(r.text for r in p.runs)]
        if len(matches) == 0:
            print(f"Error: text not found -- no paragraph in the document contains exactly {FIND!r}. Use read_document_text first to copy the exact existing text (whitespace/punctuation must match exactly).")
            sys.exit(1)
        if len(matches) > 1:
            print(f"Error: {FIND!r} appears in {len(matches)} different paragraphs -- ambiguous, refusing to guess which one. Include more surrounding text in \\'find\\' to make it unique to one paragraph.")
            sys.exit(1)
        para = matches[0]
        old_text = ''.join(r.text for r in para.runs)
        new_text = old_text.replace(FIND, REPLACE)
        # Keeps the FIRST run's own formatting (bold/italic/color/font/
        # size all live on the run, not the paragraph) rather than
        # resetting to plain default text -- a real limitation when the
        # target paragraph mixes multiple different run stylings, but a
        # predictable, documented one: the replacement inherits whatever
        # the paragraph's first run looked like.
        first_run = para.runs[0] if para.runs else None
        for run in list(para.runs):
            run.text = ''
        if para.runs:
            para.runs[0].text = new_text
        else:
            para.add_run(new_text)
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        doc.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `Modification d'un passage de ${path.basename(filePath)}`, existed, backupPath);
    return `Replaced the matching passage in "${filePath}". ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing edit_word_document script: ${formatExecError(e)}`;
  }
}


// Word/PowerPoint's default look already comes from their own bundled
// document theme (docx/python-pptx's default Heading style carries an
// accent color and larger bold font automatically, with zero color params
// set) -- a PDF built by pdfkit has no such built-in theme, every pixel is
// drawn by hand, so "no color specified" previously meant literally plain
// black text throughout, the one format visibly less finished than the
// other two. Explicit user report: PDF needs "un minimum présentable comme
// word, ppt". Title/headings now default to this accent color instead of
// black when the caller doesn't ask for a specific one -- matches tier 2 of
// the three-tier styling rule (new content, no preference stated -> give a
// presentable default) -- body text (paragraphs/bullets/table rows) stays
// plain black, same as normal document body text under a real heading style.
const PRESENTABLE_ACCENT_COLOR = '1F3864';
// Same palette used by the PowerPoint engine's own STAT_CARD_COLORS (that
// one lives inside a generated Python script string, this is the TS-side
// equivalent for Word/PDF's own stat-card sections) -- one consistent set
// of accent colors across every format this app generates, not a different
// one invented per engine.
const STAT_CARD_COLORS = ['1F3864', '1F4E79', '0284C7', '475569', '1E3A8A'];

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
};

// 2026-08-20, real bug found live while building the new PDF `image`
// section (cross-agent synergy plan): a plain `file://` URL (built via
// pathToFileURL, the technique this file's OWN backgroundImagePath field
// for PowerPoint already used) rendered as a broken-image icon in BOTH
// page.screenshot() and page.pdf() -- confirmed with a minimal isolated
// repro, nothing specific to PDF. Chromium blocks a page whose own origin
// isn't itself file:// (which page.setContent()'s content never is, even
// when the HTML text embeds a file:// URL) from loading file:// sub-
// resources -- a real, standard browser security restriction, not a bug
// in this app's own code, but one this app's OWN images were silently
// hitting. Reading the file and inlining it as a base64 data: URI
// sidesteps the restriction entirely (no cross-origin/file-access
// question at all) instead of relaxing Chromium's own security flags.
// Used here AND for backgroundImagePath (buildSlideHtml) -- same root
// cause, same fix, both call sites updated together rather than only
// fixing the one this round's own feature happened to touch.
async function localImageToDataUri(filePath: string): Promise<string | null> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(filePath);
  } catch {
    return null;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT[ext] ?? 'image/png';
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

// Real bug found live 2026-08-18, real screenshot: literal "**Healthcare:**"
// showing up as raw asterisks in a generated PDF -- Word's own createWordDocument/
// appendWordDocument got a markdown-bold/italic parser back in an earlier round
// (add_markdown_runs, the exact same "- "/"**"-stripping training habit the model
// falls into everywhere), but renderPdfBodyHtml below was never given the
// equivalent -- every text field here went straight through escapeHtml with no
// markdown parsing at all. Same split-on-alternation approach as Word's own
// regex (`\*\*.+?\*\*|\*.+?\*`, bold tried first) for consistent behavior across
// formats, just emitting <strong>/<em> instead of a bold/italic run.
function formatMarkdownHtml(s: string): string {
  // 2026-08-19, real screenshot: a slide's content came back as one long
  // line with literal, visible "\n" (backslash + letter n, not a real
  // newline character) between points -- the model over-escaped when
  // building the tool-call JSON. Every caller of this function is the
  // single shared place text from the model reaches the page, so
  // normalizing a literal "\n" into a real newline here (before the
  // markdown split/escape below) fixes it everywhere at once: callers that
  // convert real newlines to <br> afterward now do so correctly, and
  // callers that don't (titles, card text, table cells) get a harmless
  // collapsed space instead of garbage backslash-n text.
  const normalized = String(s).replace(/\\n/g, '\n');
  const parts = normalized.split(/(\*\*.+?\*\*|\*.+?\*)/);
  return parts
    .map((part) => {
      if (!part) return '';
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return `<strong>${escapeHtml(part.slice(2, -2))}</strong>`;
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return `<em>${escapeHtml(part.slice(1, -1))}</em>`;
      }
      return escapeHtml(part);
    })
    .join('');
}

async function iconSvgInner(name: string, sizePx?: number): Promise<string> {
  const inner = await loadIconMarkup(name);
  if (!inner) return '';
  // sizePx is an inline style, so it wins over the class-based
  // `.card-icon svg { width: 36px; ... }` rule in slideDeckCss -- used by
  // buildSlideHtml's content-scaling (see contentBlockScale) to grow an
  // icon along with everything else on a sparse slide.
  const sizeStyle = sizePx ? ` style="width:${sizePx}px;height:${sizePx}px"` : '';
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${sizeStyle}>${inner}</svg>`;
}

// Real flexbox/grid layout since 2026-08-18 (explicit request: "il faut
// utiliser des flexbox", "très très basic et nul" about the previous
// version) -- rendered via a real headless Chromium (Playwright), not
// xhtml2pdf. xhtml2pdf's reportlab-based engine only understands old
// table/float CSS, no flexbox at all -- confirmed live this session with a
// real, hard-to-diagnose bug (an empty <td> silently broke
// table-layout:fixed's column widths) that doesn't exist in a real browser
// engine. WeasyPrint (the other common Python choice) needs Pango/Cairo,
// not installed and historically painful on Windows; Chromium via
// Playwright needed no such native dependency wrangling and gives full,
// current CSS support plus real inline SVG icons (see iconSvgInner --
// same lucide-static icon set already used by create_infographic/
// PowerPoint's stat cards, loaded via the shared loadIconMarkup export).
async function renderPdfBodyHtml(sections: DocSection[]): Promise<string> {
  const parts: string[] = [];
  for (const s of sections) {
    if (s.type === 'heading') {
      const level = Math.min(Math.max(Math.round(s.level ?? 1), 1), 3);
      const styleParts: string[] = [];
      if (s.color) styleParts.push(`color:#${s.color.replace('#', '')}`);
      if (s.bold === false) styleParts.push('font-weight:normal');
      const styleAttr = styleParts.length ? ` style="${styleParts.join(';')}"` : '';
      const icon = s.icon ? `<span class="section-icon">${await iconSvgInner(s.icon)}</span>` : '';
      parts.push(`<h${level} class="section h${level}"${styleAttr}>${icon}<span>${formatMarkdownHtml(s.text ?? '')}</span></h${level}>`);
    } else if (s.type === 'paragraph') {
      const styleParts: string[] = [];
      if (s.color) styleParts.push(`color:#${s.color.replace('#', '')}`);
      if (s.bold) styleParts.push('font-weight:bold');
      if (s.italic) styleParts.push('font-style:italic');
      const styleAttr = styleParts.length ? ` style="${styleParts.join(';')}"` : '';
      parts.push(`<p class="body-text"${styleAttr}>${formatMarkdownHtml(s.text ?? '')}</p>`);
    } else if (s.type === 'bullets') {
      const styleAttr = s.color ? ` style="color:#${s.color.replace('#', '')}"` : '';
      const items = (s.items ?? [])
        .map((item) => `<li${styleAttr}><span class="bullet-dot"></span><span>${formatMarkdownHtml(item)}</span></li>`)
        .join('');
      parts.push(`<ul class="bullets">${items}</ul>`);
    } else if (s.type === 'table' && s.rows && s.rows.length > 0) {
      const rows = s.rows;
      const headerColor = s.headerColor;
      const headerStyleAttr = headerColor ? ` style="background:#${headerColor.replace('#', '')};color:inherit"` : '';
      const rowsHtml = rows
        .map((row, ri) => {
          const totalRow = ri > 0 && (row[0] ?? '').trim().toLowerCase().startsWith('total');
          if (ri === 0) {
            const cells = row.map((c) => `<th${headerStyleAttr}>${formatMarkdownHtml(c) || '&nbsp;'}</th>`).join('');
            return `<tr>${cells}</tr>`;
          }
          const cssClass = totalRow ? 'total' : (ri - 1) % 2 === 1 ? 'zebra' : '';
          const cells = row.map((c) => `<td>${formatMarkdownHtml(c) || '&nbsp;'}</td>`).join('');
          return `<tr class="${cssClass}">${cells}</tr>`;
        })
        .join('');
      parts.push(`<table class="data">${rowsHtml}</table>`);
    } else if (s.type === 'callout' && s.text) {
      const styleParts: string[] = [];
      if (s.backgroundColor) styleParts.push(`background:#${s.backgroundColor.replace('#', '')}`);
      const styleAttr = styleParts.length ? ` style="${styleParts.join(';')}"` : '';
      const textStyleAttr = s.textColor ? ` style="color:#${s.textColor.replace('#', '')}"` : '';
      const icon = await iconSvgInner(s.icon || 'info');
      parts.push(
        `<div class="callout"${styleAttr}><span class="callout-icon">${icon}</span>` +
          `<span class="callout-text"${textStyleAttr}>${formatMarkdownHtml(s.text)}</span></div>`
      );
    } else if (s.type === 'stats' && s.items && s.items.length > 0) {
      // Real user test, real screenshot: a rainbow of blue/green/amber
      // stat cards on a PDF whose whole theme is meant to be blue-only --
      // root cause was THIS override, not the theme palette (already
      // fixed once, correctly, and still bypassed). The office sub-agent
      // routinely picks its own "semantic" colors per stat (green for a
      // good number, amber for a time-related one, etc.) when a `color`
      // field is available at all, the same well-worn LLM dashboard
      // habit no amount of prompt wording reliably suppressed across 3
      // separate rounds of trying. Ignored unconditionally now -- every
      // stat card always uses the theme's own CSS `:nth-child()` rotation
      // (see the template's own stylesheet), full stop, regardless of
      // what the model asks for. This is a deliberate, permanent policy
      // for this one element, not an oversight: consistent on-brand
      // color is worth more here than per-card customization ever was.
      const cards = await Promise.all(
        s.items.map(async (stat) => {
          const icon = stat.icon ? `<span class="stat-icon">${await iconSvgInner(stat.icon)}</span>` : '';
          return (
            `<div class="stat-card">${icon}` +
            `<span class="stat-value">${escapeHtml(stat.value ?? '')}</span>` +
            `<span class="stat-label">${escapeHtml(stat.label ?? '')}</span></div>`
          );
        })
      );
      parts.push(`<div class="stats-row">${cards.join('')}</div>`);
    } else if (s.type === 'image' && s.path) {
      // 2026-08-20, cross-agent synergy plan: same field/contract as
      // Word's own new 'image' DocSection case (see its doc comment) --
      // PDF had the identical gap. "Silently skipped if the path doesn't
      // exist" matches the established contract create_powerpoint's own
      // backgroundImage field already uses. Inlined as a base64 data URI
      // (localImageToDataUri, see its own doc comment) rather than a
      // file:// URL -- confirmed live that a plain file:// src renders as
      // a broken-image icon in this Chromium pipeline.
      const dataUri = await localImageToDataUri(s.path);
      if (dataUri) {
        // 96 CSS px/inch is the standard web-to-print conversion (and
        // matches what Inches() means on the Word side of this same
        // field), so a given `width` value looks the same size across
        // both formats.
        const widthPx = Math.round((s.width ?? 5.5) * 96);
        const caption = s.caption
          ? `<div style="text-align:center;font-style:italic;font-size:0.85em;opacity:0.75;margin-top:6px;">${formatMarkdownHtml(s.caption)}</div>`
          : '';
        parts.push(
          `<div style="margin:12px 0;"><img src="${dataUri}" style="max-width:${widthPx}px;width:100%;display:block;margin:0 auto;" />${caption}</div>`
        );
      }
    }
  }
  return parts.join('\n');
}

// 2026-08-19, full rebuild: after 2 straight rounds of real, evidence-
// grounded point-fixes (7 distinct real bugs, all the same underlying
// class -- manually computed EMU positions/heights getting a size or
// wrap-count wrong) the user asked, explicitly and twice, for a "refonte
// intégrale" rather than more incremental python-pptx patches, and chose
// (via a direct trade-off question: fully editable-but-fragile vs.
// bulletproof-but-flat-image) to render slides the SAME way this file
// already renders PDFs -- real Chromium + flexbox via Playwright, not
// hand-computed shape math. Every slide is composed as a standalone HTML
// document, screenshotted at a fixed 1920x1080 (16:9) viewport, and the
// resulting PNG is embedded as a single full-slide picture in the .pptx.
// This eliminates the ENTIRE bug class python-pptx's manual positioning
// caused (wrong wrap counts, wrong heights, dead space, misaligned
// icons) the same way it never existed for the Chromium-based PDF engine
// -- the tradeoff, made explicit to and accepted by the user, is that
// slide text is no longer editable inside PowerPoint afterward (each
// slide is one image, not real shapes/placeholders).
const SLIDE_PX_WIDTH = 1920;
const SLIDE_PX_HEIGHT = 1080;

// Same rotation idea as the old python-pptx STAT_CARD_COLORS cycling
// (never repeats the same color as its immediate neighbor across a
// small deck) -- kept here in TS since card/stat coloring is now decided
// while building HTML, not inside a generated Python script.
function rotationColor(palette: ThemePalette, index: number, excludeAccent: boolean): string {
  const pool = excludeAccent ? palette.statColors.filter((c) => c !== palette.accent) : palette.statColors;
  const colors = pool.length ? pool : palette.statColors;
  return colors[index % colors.length];
}

function contrastTextColor(bgHex: string | null, accent: string): string {
  const hex = (bgHex || '').replace('#', '');
  if (hex.length !== 6) return accent;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance < 140 ? 'FFFFFF' : accent;
}

function slideDeckCss(palette: ThemePalette, markerColor: string): string {
  return `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: ${SLIDE_PX_WIDTH}px; height: ${SLIDE_PX_HEIGHT}px; overflow: hidden; }
    body { font-family: "${palette.bodyFont}", "Segoe UI", Calibri, Arial, sans-serif; color: #${palette.bodyColor}; background: #FFFFFF; }
    .slide { position: relative; width: ${SLIDE_PX_WIDTH}px; height: ${SLIDE_PX_HEIGHT}px; display: flex; flex-direction: column; padding: 90px 110px; overflow: hidden; }
    .slide-bg-image { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; }
    .slide-scrim { position: absolute; inset: 0; background: rgba(0,0,0,0.35); z-index: 1; }
    .slide-header { position: relative; z-index: 2; display: flex; align-items: center; gap: 28px; }
    .slide-title { font-size: 52px; font-weight: 800; line-height: 1.15; }
    .icon-badge { flex: none; width: 84px; height: 84px; border-radius: 18px; display: flex; align-items: center; justify-content: center; }
    .icon-badge svg { width: 46px; height: 46px; color: #FFFFFF; }
    .slide-body { position: relative; z-index: 2; flex: 1; display: flex; flex-direction: column; justify-content: flex-start; margin-top: 44px; gap: 26px; min-height: 0; }
    .slide-body.centered { justify-content: center; }
    .body-text { font-size: 27px; line-height: 1.55; }
    .body-text strong { font-weight: 700; }
    ol.bullets { list-style: decimal; padding-left: 50px; display: flex; flex-direction: column; gap: 24px; }
    ol.bullets li { font-size: 29px; line-height: 1.4; }
    /* 2026-08-19, real screenshot: hardcoded to the theme's own accent
       (a dark navy/near-black) regardless of the slide's actual
       background -- unreadable on a slide with a dark sticky
       backgroundColor (the marker all but disappeared next to the
       readable white body text right beside it). Now follows the same
       contrast-aware color the body text itself already uses. */
    ol.bullets li::marker { font-weight: 700; color: #${markerColor}; }
    .cards-row, .stats-row { display: flex; gap: 36px; align-items: stretch; }
    .content-card { flex: 1; background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 20px; padding: 38px; display: flex; flex-direction: column; gap: 18px; min-width: 0; }
    .content-card .card-icon { width: 66px; height: 66px; border-radius: 15px; display: flex; align-items: center; justify-content: center; }
    .content-card .card-icon svg { width: 36px; height: 36px; color: #FFFFFF; }
    .content-card .card-title { font-size: 27px; font-weight: 700; }
    .content-card .card-desc { font-size: 22px; line-height: 1.5; color: #${palette.bodyColor}; }
    .stat-card { flex: 1; border-radius: 20px; padding: 46px 30px; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 14px; color: #FFFFFF; min-width: 0; }
    .stat-card .stat-icon { width: 62px; height: 62px; border-radius: 50%; border: 3px solid #FFFFFF; display: flex; align-items: center; justify-content: center; }
    .stat-card .stat-icon svg { width: 32px; height: 32px; color: #FFFFFF; }
    .stat-value { font-size: 44px; font-weight: 800; word-break: break-word; }
    .stat-label { font-size: 20px; opacity: 0.9; text-transform: uppercase; letter-spacing: 0.03em; }
    /* 2026-08-19, real screenshot: data-row cells had no background/color
       of their own -- they inherited whatever the SLIDE's own bodyColor
       happened to be (e.g. white, on a dark custom-background slide),
       which read fine on odd (transparent, showing the dark slide
       through) rows but went nearly illegible on even/zebra rows (a
       light background with that same inherited white text). The table
       is now a genuinely opaque "card" floating on the slide, like
       .content-card already is -- its own fixed white/zebra backgrounds
       and a fixed dark text color, regardless of what the slide itself
       is doing. */
    table.data-table { width: 100%; border-collapse: collapse; border-radius: 16px; overflow: hidden; background: #FFFFFF; }
    table.data-table th { background: #${palette.accent2}; color: #FFFFFF; padding: 22px 28px; font-size: 21px; text-align: left; font-weight: 700; }
    table.data-table td { padding: 20px 28px; font-size: 21px; border-bottom: 1px solid #E7ECF3; color: #${palette.bodyColor}; background: #FFFFFF; }
    table.data-table tr:nth-child(even) td { background: #${palette.zebra}; }
    /* 2026-08-19, real screenshot: a model-chosen custom backgroundColor
       on the cover slide (overriding the default gradient) still counts
       as isCover for LAYOUT purposes (centered, big title, a real
       subtitle) -- but these rules used to live under .cover-slide,
       which was only added when the DEFAULT gradient applied. Any cover
       slide with its own explicit background lost the subtitle/accent-
       line styling entirely (fell back to tiny unstyled paragraph text)
       and the centered layout, leaving a huge dead area below a tiny
       title crammed in the corner. .cover-layout now carries every rule
       that depends only on "this is the title slide", independent of
       which background is actually in play; .cover-slide (still applied
       only for the default gradient) carries just the background/color
       itself. */
    .cover-layout { justify-content: center; align-items: flex-start; }
    .cover-layout .slide-title { font-size: 66px; }
    .cover-layout .subtitle { position: relative; z-index: 2; font-size: 30px; opacity: 0.92; margin-top: 24px; max-width: 1500px; line-height: 1.5; }
    .cover-layout .accent-line { position: relative; z-index: 2; width: 70px; height: 5px; background: rgba(255,255,255,0.6); border-radius: 3px; margin-top: 26px; }
    .cover-slide { background: linear-gradient(135deg, #${palette.accent} 0%, #${palette.accent2} 100%); color: #FFFFFF; }
    .cover-slide .accent-line { background: rgba(255,255,255,0.85); }
    .page-number { position: absolute; z-index: 2; right: 40px; bottom: 34px; font-size: 18px; opacity: 0.55; font-weight: 600; }
  `;
}

// 2026-08-20, explicit user directive ("c'est une IA de 31B, il faut du
// code, pas des prompts"): a weak model can be TOLD to "maximize slide
// usage" and demonstrably won't reliably comply (documented extensively
// this session -- JSON corruption, ignoring explicit anti-pattern prose).
// So instead of asking the model to write more content or pick a denser
// layout, the RENDERER deterministically grows a content block's own
// size (padding/icon/font) when there's little of it -- driven purely by
// how many items actually exist, zero model judgment involved. A 2-card
// slide now looks like a real, intentional 2-card layout instead of a
// small block adrift in mostly-empty space.
function contentBlockScale(itemCount: number): number {
  if (itemCount <= 1) return 1.7;
  if (itemCount === 2) return 1.45;
  if (itemCount === 3) return 1.15;
  return 1;
}

// 2026-08-20, real 21-slide/3-deck review: plain text/bullets still read
// as sparse even at contentBlockScale's own numbers, because a text LINE
// has no padding/border/icon bulk the way a card or stat tile does -- 4-5
// short bullet lines at contentBlockScale(4)=1x (unchanged) only filled
// roughly a third of the body height in a real render, unlike 4 cards at
// the same scale which already look complete. Text needs a shallower,
// more generous curve of its own rather than reusing the card/stat one.
function textBlockScale(lineCount: number): number {
  if (lineCount <= 1) return 1.5;
  if (lineCount === 2) return 1.4;
  if (lineCount === 3) return 1.3;
  if (lineCount === 4) return 1.2;
  if (lineCount <= 6) return 1.1;
  return 1;
}

async function renderSlideCardsRow(cards: any[], palette: ThemePalette): Promise<string> {
  const scale = contentBlockScale(cards.length);
  const pad = Math.round(38 * scale);
  const gap = Math.round(18 * scale);
  const iconSize = Math.round(66 * scale);
  const iconSvgSize = Math.round(36 * scale);
  const titleSize = Math.round(27 * scale);
  const descSize = Math.round(22 * scale);
  const html = await Promise.all(
    cards.map(async (card, i) => {
      const color = rotationColor(palette, i, false);
      const iconName = card.icon || inferIconFromText(`${card.title ?? ''} ${card.description ?? ''}`);
      const icon = iconName
        ? `<span class="card-icon" style="background:#${color};width:${iconSize}px;height:${iconSize}px">${await iconSvgInner(iconName, iconSvgSize)}</span>`
        : '';
      return (
        `<div class="content-card" style="padding:${pad}px;gap:${gap}px">${icon}` +
        `<span class="card-title" style="color:#${color};font-size:${titleSize}px">${formatMarkdownHtml(String(card.title ?? ''))}</span>` +
        `<span class="card-desc" style="font-size:${descSize}px">${formatMarkdownHtml(String(card.description ?? ''))}</span></div>`
      );
    })
  );
  return `<div class="cards-row">${html.join('')}</div>`;
}

async function renderSlideStatsRow(stats: any[], palette: ThemePalette): Promise<string> {
  const scale = contentBlockScale(stats.length);
  const padV = Math.round(46 * scale);
  const padH = Math.round(30 * scale);
  const gap = Math.round(14 * scale);
  const iconSize = Math.round(62 * scale);
  const iconSvgSize = Math.round(32 * scale);
  const valueSize = Math.round(44 * scale);
  const labelSize = Math.round(20 * scale);
  const html = await Promise.all(
    stats.map(async (stat, i) => {
      const color = rotationColor(palette, i, false);
      const iconName = stat.icon || inferIconFromText(`${stat.label ?? ''} ${stat.value ?? ''}`);
      const icon = iconName
        ? `<span class="stat-icon" style="width:${iconSize}px;height:${iconSize}px">${await iconSvgInner(iconName, iconSvgSize)}</span>`
        : '';
      return (
        `<div class="stat-card" style="background:#${color};padding:${padV}px ${padH}px;gap:${gap}px">${icon}` +
        `<span class="stat-value" style="font-size:${valueSize}px">${escapeHtml(String(stat.value ?? ''))}</span>` +
        `<span class="stat-label" style="font-size:${labelSize}px">${escapeHtml(String(stat.label ?? ''))}</span></div>`
      );
    })
  );
  return `<div class="stats-row">${html.join('')}</div>`;
}

function renderSlideTable(rows: string[][], headerColor: string | undefined, palette: ThemePalette): string {
  if (!rows.length) return '';
  const headerStyle = headerColor ? ` style="background:#${headerColor.replace('#', '')}"` : '';
  const headerCells = (rows[0] ?? []).map((c) => `<th${headerStyle}>${formatMarkdownHtml(c) || '&nbsp;'}</th>`).join('');
  const bodyRows = rows
    .slice(1)
    .map((row) => `<tr>${row.map((c) => `<td>${formatMarkdownHtml(c) || '&nbsp;'}</td>`).join('')}</tr>`)
    .join('');
  return `<table class="data-table"><tr>${headerCells}</tr>${bodyRows}</table>`;
}

// Bullet detection relaxed the same way create_powerpoint's old python
// renderer was (2026-08-19 fixed live): 2-6 short-ish lines read as a
// list regardless of whether the model actually typed a "-"/"*" marker,
// since the model reliably sends plain short lines without one.
function looksLikeBulletLines(contentText: string): string[] | null {
  const rawLines = contentText.split('\n').filter((l) => l.trim());
  if (rawLines.length < 2 || rawLines.length > 6) return null;
  if (rawLines.some((l) => l.length > 180)) return null;
  return rawLines.map((l) => l.replace(/^\s*[-*•]\s+/, ''));
}

// 2026-08-19, explicit user request ("il manque la possibilité d'écrire
// librement... des points, des intro..., des explications"): this used to
// be a strict if/else-if chain -- table, ELSE cards, ELSE stats, ELSE
// text -- so a slide with BOTH a real intro sentence (`content`) AND a
// `cards`/`stats` row silently lost the intro text entirely, no error, no
// signal. `.slide-body` is already a flex column with its own `gap`
// (slideDeckCss), so simply concatenating whichever blocks are actually
// present (in a natural reading order: free text first, then the
// structured cards/stats row) stacks them correctly with no extra CSS
// needed. `type: "table"` stays the one true exception, exclusive by
// design (the tool schema already tells the model a table slide renders
// ONLY the table) -- not a bug, a real layout constraint (a table plus a
// cards row competing for the same slide would fight for space).
// 2026-08-20, explicit user directive ("il faut du code" not prompts, for
// a 31B model): the tool-description wording asking the model to vary
// cards/bullets (32nd round) is unverifiable and, per this same user,
// not to be trusted as the primary lever. This makes variety a property
// of the RENDERER instead: every OTHER content slide with a `cards` array
// renders it as a real bulleted list (bold title lead-in + description,
// same `.bullets` markup/contrast-aware markers already used for plain
// `content` bullets) instead of a boxed card row -- driven purely by the
// slide's own position in the deck, not by content analysis or model
// choice, so a deck always has a genuine mix of the two looks regardless
// of what the model sends.
function useBulletVariantForCards(idx: number): boolean {
  return idx % 2 === 1;
}

async function renderSlideBodyHtml(
  slide: any,
  palette: ThemePalette,
  isTableSlide: boolean,
  contentText: string,
  idx: number
): Promise<string> {
  if (isTableSlide) {
    return renderSlideTable((slide.rows as string[][]) ?? [], slide.headerColor, palette);
  }
  const blocks: string[] = [];
  // Only scale up free text when it's the ONLY thing on the slide -- next
  // to a cards/stats row it's meant to stay a short, secondary intro, not
  // compete with the structured block below it for visual weight.
  const hasStructuredBlock =
    (Array.isArray(slide.cards) && slide.cards.length > 0) || (Array.isArray(slide.stats) && slide.stats.length > 0);
  if (contentText) {
    const bulletLines = looksLikeBulletLines(contentText);
    if (bulletLines) {
      const scale = hasStructuredBlock ? 1 : textBlockScale(bulletLines.length);
      const fontSize = Math.round(29 * scale);
      const gap = Math.round(24 * scale);
      blocks.push(
        `<ol class="bullets" style="gap:${gap}px">` +
          bulletLines.map((l) => `<li style="font-size:${fontSize}px">${formatMarkdownHtml(l)}</li>`).join('') +
          `</ol>`
      );
    } else {
      // 2026-08-20, real transcript: a slide combining a real intro
      // sentence with several short bullet-like lines (over the strict
      // looksLikeBulletLines line-count/per-line-length rule, so it fell
      // through to here as ONE block) was scored by raw character length
      // of the WHOLE string -- easily 300+ chars once the bullets were
      // appended, so it got NO scale-up at all despite rendering as only
      // 4-5 short visual rows with most of the slide still empty below.
      // Multi-line content (even when it doesn't qualify as a strict
      // bullet list) is measured by its real LINE count instead, same as
      // the bullets branch above -- character length is only the right
      // signal for a genuinely single-line paragraph.
      const rawLines = contentText.split('\n').filter((l) => l.trim());
      const scale = hasStructuredBlock
        ? 1
        : rawLines.length >= 2
          ? textBlockScale(rawLines.length)
          : contentText.length < 150
            ? 1.4
            : contentText.length < 300
              ? 1.15
              : 1;
      const fontSize = Math.round(27 * scale);
      blocks.push(`<p class="body-text" style="font-size:${fontSize}px">${formatMarkdownHtml(contentText).replace(/\n/g, '<br>')}</p>`);
    }
  }
  if (Array.isArray(slide.cards) && slide.cards.length) {
    blocks.push(
      useBulletVariantForCards(idx)
        ? renderCardsAsBulletList(slide.cards, palette)
        : await renderSlideCardsRow(slide.cards, palette)
    );
  }
  if (Array.isArray(slide.stats) && slide.stats.length) {
    blocks.push(await renderSlideStatsRow(slide.stats, palette));
  }
  return blocks.join('');
}

// Same underlying cards data (title + description), rendered as a real
// bulleted list instead of boxed cards -- see useBulletVariantForCards'
// own doc comment. A bold, per-item accent-colored title lead-in keeps
// the same visual identity (rotationColor) cards already use, just in
// list form. Scaled the same way plain content bullets are (fewer items
// -> bigger text) since this replaces that exact "fill the space" need
// for slides that happen to land on the bullet variant.
function renderCardsAsBulletList(cards: any[], palette: ThemePalette): string {
  const scale = textBlockScale(cards.length);
  const fontSize = Math.round(29 * scale);
  const gap = Math.round(26 * scale);
  const items = cards
    .map((card, i) => {
      const color = rotationColor(palette, i, false);
      const title = formatMarkdownHtml(String(card.title ?? ''));
      const desc = formatMarkdownHtml(String(card.description ?? ''));
      return (
        `<li style="font-size:${fontSize}px"><strong style="color:#${color}">${title}</strong>` +
        (desc ? ` — ${desc}` : '') +
        `</li>`
      );
    })
    .join('');
  return `<ol class="bullets" style="gap:${gap}px">${items}</ol>`;
}

// Sticky-background state (a backgroundColor set on one slide carries
// forward to every slide after it until changed again, same documented
// behavior as the old python-pptx engine's tool schema) lives here, in
// the caller's loop, rather than inside this per-slide function.
async function buildSlideHtml(
  theme: DocumentTheme,
  slide: any,
  idx: number,
  currentBg: string | null,
  totalSlides: number
): Promise<string> {
  const palette = DOCUMENT_THEME_PALETTES[theme];
  const isCover = idx === 0;
  const items = Array.isArray(slide.items) ? slide.items : null;
  const rawContent = typeof slide.content === 'string' ? slide.content : '';
  // 2026-08-19, real transcript: a slide with a real, well-formed `rows`
  // array (a genuine comparison table, header row + 3 data rows) still
  // rendered completely blank -- the model included `rows` but left out
  // the separate `type: "table"` marker this check also required, and
  // `rows` has no other meaning anywhere else in this schema, so
  // requiring BOTH was pure risk for zero disambiguation benefit. A
  // well-formed rows array is unambiguous on its own now.
  const isTableSlide = Array.isArray(slide.rows) && slide.rows.length > 0;
  const contentText = isTableSlide ? '' : rawContent || (items ? items.map(String).join('\n') : '');

  const useCoverBg = isCover && !currentBg;
  const bgColorHex = currentBg ? currentBg.replace('#', '') : null;
  const titleColorDefault = useCoverBg ? 'FFFFFF' : contrastTextColor(bgColorHex, palette.accent);
  const titleColor = (slide.titleColor as string | undefined)?.replace('#', '') || titleColorDefault;
  const titleBold = slide.titleBold !== false; // bold by default, same as before
  const bodyColorOverride = (slide.bodyColor as string | undefined)?.replace('#', '');
  const bodyColor = bodyColorOverride || (useCoverBg || bgColorHex ? titleColorDefault : palette.bodyColor);

  const iconName = slide.icon ? String(slide.icon) : null; // strictly opt-in, no inference -- see prior "trop de formes" fix
  const slideAccent = rotationColor(palette, idx, true);
  const iconHtml = iconName
    ? `<span class="icon-badge" style="background:#${slideAccent}">${await iconSvgInner(iconName)}</span>`
    : '';

  const bodyHtml = await renderSlideBodyHtml(slide, palette, isTableSlide, contentText, idx);
  // 2026-08-19, real screenshots (7-slide deck): every non-cover content
  // slide used `justify-content: flex-start`, so a short body (a 2-card
  // row, a one-line paragraph, a compact stat row) hugged the top and left
  // 50-60% of the slide as dead black/white space below it -- the exact
  // "trop de vide, pas maximisé" complaint. There's no dynamic sizing that
  // grows cards/stats/text to fill unused height, so centering the whole
  // body block vertically is what actually removes the empty band (was
  // already the special-case behavior for a cover or a body with no
  // content at all -- now applied unconditionally, since a full/near-full
  // body looks identical whether centered or top-aligned, and a short one
  // no longer looks cut off).
  const isCentered = true;

  let bgImageHtml = '';
  let scrimHtml = '';
  if (slide.backgroundImagePath) {
    // 2026-08-20, real bug found live while adding PDF's own image support
    // (localImageToDataUri, see its doc comment): a plain file:// URL --
    // what this used before -- renders as a broken-image icon in this same
    // Chromium screenshot pipeline (Chromium blocks a non-file:// page from
    // loading a file:// sub-resource). This field existed since an earlier
    // round but was never actually visually confirmed with a real custom
    // image, only with backgroundColor -- inlining as base64 fixes it for
    // real, verified live this round.
    const dataUri = await localImageToDataUri(String(slide.backgroundImagePath));
    if (dataUri) {
      bgImageHtml = `<img class="slide-bg-image" src="${dataUri}">`;
      scrimHtml = '<div class="slide-scrim"></div>';
    }
  }

  const slideClasses = ['slide'];
  if (isCover) slideClasses.push('cover-layout');
  if (useCoverBg) slideClasses.push('cover-slide');
  const slideStyle = !useCoverBg && bgColorHex ? ` style="background:#${bgColorHex}"` : '';

  const subtitleHtml =
    isCover && contentText
      ? `<p class="subtitle" style="color:#${bodyColor}">${formatMarkdownHtml(contentText).replace(/\n/g, '<br>')}</p>`
      : '';

  // Inline color (not the CSS default) whenever this cover slide isn't
  // using the default gradient, matching the same contrast-aware
  // bodyColor the title/subtitle already use -- the plain CSS default
  // (a translucent white) would be near-invisible on a light custom
  // background.
  const accentLineHtml = isCover
    ? `<div class="accent-line"${useCoverBg ? '' : ` style="background:#${bodyColor}"`}></div>`
    : '';

  const bodySection = isCover
    ? ''
    : `<div class="slide-body${isCentered ? ' centered' : ''}" style="color:#${bodyColor}">${bodyHtml}</div>`;

  // 2026-08-19, explicit user request ("un numero de page", "une marge en
  // bas"): no page number existed anywhere before this. Skipped on the
  // cover (same convention real decks use -- a title slide doesn't number
  // itself) and given its own contrast-aware color, same technique as the
  // title/marker colors above, so it stays legible against a dark custom
  // background. Sits INSIDE the slide's own existing 90px bottom padding
  // (slideDeckCss's `.slide` padding, unchanged) rather than adding new
  // page real estate -- that padding IS the bottom margin the request
  // asked for, now with something anchoring it instead of empty space.
  const pageNumberHtml =
    !isCover && totalSlides > 1
      ? `<div class="page-number" style="color:#${titleColorDefault}">${idx + 1} / ${totalSlides}</div>`
      : '';

  return `<!doctype html><html><head><meta charset="utf-8"><style>${slideDeckCss(palette, titleColorDefault)}</style></head>` +
    `<body><div class="${slideClasses.join(' ')}"${slideStyle}>` +
    bgImageHtml + scrimHtml +
    `<div class="slide-header"><span class="slide-title" style="color:#${titleColor};font-weight:${titleBold ? 800 : 400}">${formatMarkdownHtml(String(slide.title ?? ''))}</span>${iconHtml}</div>` +
    subtitleHtml +
    accentLineHtml +
    bodySection +
    pageNumberHtml +
    `</div></body></html>`;
}

// One Chromium instance for the whole deck (not one per slide) -- same
// reasoning as launching once per document elsewhere in this file, just
// looped across N screenshots instead of a single page.pdf() call.
async function renderSlidesToImages(
  theme: DocumentTheme,
  slides: any[],
  outDir: string,
  workspaceDir: string,
  startIndex = 0,
  // 2026-08-19: total slide count for the "N / total" page-number footer
  // (buildSlideHtml) -- defaults to just this batch's own length (correct
  // for create_powerpoint, a brand-new deck), but append_powerpoint passes
  // the REAL total (existing + new) so numbering continues correctly
  // instead of restarting as if the new slides were their own deck.
  totalSlidesOverride?: number
): Promise<string[]> {
  await fs.mkdir(outDir, { recursive: true });
  await resolveSlideBackgroundImages(slides, workspaceDir);
  const browser = await chromium.launch();
  const imagePaths: string[] = [];
  const totalSlides = totalSlidesOverride ?? slides.length;
  try {
    const page = await browser.newPage({ viewport: { width: SLIDE_PX_WIDTH, height: SLIDE_PX_HEIGHT } });
    let currentBg: string | null = null;
    for (let i = 0; i < slides.length; i++) {
      const slide = slides[i] ?? {};
      if (slide.backgroundColor === 'none') currentBg = null;
      else if (slide.backgroundColor) currentBg = String(slide.backgroundColor);
      // startIndex lets append_powerpoint render its new slides starting
      // above 0 -- idx===0 is treated as the deck's own cover slide inside
      // buildSlideHtml, which must never apply to a slide being appended
      // to a file that already has its own cover on slide 1.
      const html = await buildSlideHtml(theme, slide, startIndex + i, currentBg, totalSlides);
      await page.setContent(html, { waitUntil: 'load' });
      const imgPath = path.join(outDir, `slide_${i}.png`);
      await page.screenshot({ path: imgPath });
      imagePaths.push(imgPath);
    }
  } finally {
    await browser.close();
  }
  return imagePaths;
}

export async function createPdfDocument(
  filePath: string,
  title: string,
  sections: DocSection[],
  theme?: DocumentTheme,
  subtitle?: string
): Promise<string> {
  const resolvedTheme = resolveTheme(theme);
  const templatePath = pdfTemplatePath(resolvedTheme);
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });

  // Real bug found live 2026-08-18, real screenshot: the cover showed
  // "RAPPORT" TWICE -- the small eyebrow label (always hardcoded there by
  // design) AND the big title itself. The model had passed the literal
  // word "RAPPORT" as `title` while the REAL title ("L'Intelligence
  // Artificielle et l'Avenir du Travail") sat as the very first heading in
  // `sections` instead -- right after having just read the source Word
  // document's raw XML via read_file, a plausible mix-up given how much
  // low-signal XML noise sits between the real title and this call. A
  // narrow, bounded backstop: if `title` is one of a short list of known
  // generic placeholder words AND the first section is a heading with
  // meaningfully richer text, use THAT as the real title instead (and
  // drop it from the body -- otherwise it would show up twice, once on
  // the cover, once again as the very first thing in the body).
  // Extended 2026-08-19, real screenshot: the ORIGINAL bug (title
  // literally the word "RAPPORT") was fixed, but a DIFFERENT real
  // transcript showed the cover with the eyebrow "RAPPORT" and NOTHING
  // else -- the model had omitted `title` entirely this time (not sent a
  // placeholder word, just never sent the field at all), which the
  // original condition never covered since an empty string isn't in the
  // placeholder word list. Now covers both: empty/missing title OR one of
  // the known placeholder words.
  const GENERIC_TITLE_PLACEHOLDERS = new Set(['rapport', 'report', 'document', 'présentation', 'presentation', 'titre', 'title']);
  const firstSection = sections[0];
  const looksSwappable =
    (!title.trim() || GENERIC_TITLE_PLACEHOLDERS.has(title.trim().toLowerCase())) &&
    firstSection?.type === 'heading' &&
    Boolean(firstSection.text) &&
    firstSection.text!.length > title.trim().length * 2;
  const resolvedTitle = looksSwappable ? firstSection!.text! : title;
  const resolvedSections = looksSwappable ? sections.slice(1) : sections;

  const templateHtml = await fs.readFile(templatePath, 'utf-8');
  const bodyHtml = await renderPdfBodyHtml(resolvedSections);
  const subtitleBlock = subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : '';
  const finalHtml = templateHtml
    .replace('{{TITLE}}', () => escapeHtml(resolvedTitle))
    .replace('{{SUBTITLE_BLOCK}}', () => subtitleBlock)
    .replace('{{BODY}}', () => bodyHtml);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(finalHtml);
    // Same reasoning as the Python engines' own save-retry (see writeExcel's
    // doc comment) -- a PDF viewer with this exact file open can hold a
    // write lock on Windows just like Word/Excel/PowerPoint can.
    for (let attempt = 1; ; attempt++) {
      try {
        await page.pdf({ path: filePath, format: 'A4', printBackground: true });
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (attempt >= 9 || (code !== 'EPERM' && code !== 'EBUSY')) throw e;
        await new Promise((resolve) => setTimeout(resolve, Math.min(400 * attempt, 2000)));
      }
    }
  } finally {
    await browser.close();
  }

  await recordFileCheckpoint(filePath, `${existed ? 'Régénération' : 'Création'} de ${path.basename(filePath)} (thème ${resolvedTheme})`, existed, backupPath);
  return (
    `${existed ? 'Regenerated' : 'Created'} "${filePath}" using the "${resolvedTheme}" template. ` +
    undoCheckpointNote(existed, backupPath)
  );
}


import { exec } from 'child_process';
import util from 'util';
const execAsync = util.promisify(exec);


export async function formatExcel(filePath: string, args: any): Promise<string> {
  const sheetName = args.sheet ? String(args.sheet) : undefined;
  const range = String(args.range ?? '');
  const style = args.style as any;
  if (!range || !style) return 'Missing range or style';
  
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) return 'Cannot format a non-existent file.';

  const styleJsonLiteral = toPythonJsonLiteral(style);

  const scriptPath = path.join(path.dirname(filePath), 'format_excel.py');
  const pyScript = `
import sys
import json
import base64
import os
import openpyxl
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}')
        target = '${sheetName || ''}'
        if target:
            if target in wb.sheetnames:
                sheet = wb[target]
            else:
                print(f"Sheet {target} not found")
                sys.exit(1)
        else:
            sheet = wb.active
            
        style_data = ${styleJsonLiteral}
        
        # openpyxl range string can be 'A1:B4' or 'A1'
        try:
            cells = sheet['${range}']
        except Exception as e:
            print(f"Invalid range: {e}")
            sys.exit(1)
            
        if not isinstance(cells, tuple):
            cells = ((cells,),)
        elif not isinstance(cells[0], tuple):
            cells = (cells,)
            
        for row in cells:
            for cell in row:
                if style_data.get('bold') is not None or style_data.get('fontColor') or style_data.get('italic') is not None:
                    current_font = cell.font
                    bold = style_data.get('bold', current_font.bold if current_font else False)
                    italic = style_data.get('italic', current_font.italic if current_font else False)
                    color = style_data.get('fontColor')
                    if color:
                        color = color.replace('#', '')
                        cell.font = Font(bold=bold, italic=italic, color=color)
                    else:
                        cell.font = Font(bold=bold, italic=italic, color=current_font.color if current_font else None)
                    
                if style_data.get('backgroundColor'):
                    color = style_data.get('backgroundColor').replace('#', '')
                    cell.fill = PatternFill(start_color=color, end_color=color, fill_type="solid")
                    
                if style_data.get('numberFormat'):
                    cell.number_format = style_data.get('numberFormat')

        # Same atomic-save fix as writeExcel's own wb.save (temp file +
        # os.replace, 2026-08-19) -- see its doc comment.
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        wb.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;

  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(()=>{});
    await recordFileCheckpoint(filePath, `Formatage appliqué sur ${range}`, existed, backupPath);
    return `Formatted range ${range} in "${filePath}". ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(()=>{});
    return `Error executing format_excel script: ${formatExecError(e)}`;
  }
}


// Bug found live 2026-08-14: this pointed at an absolute path inside a
// DIFFERENT AI coding tool's own scratch directory
// (...\.gemini\antigravity\brain\<session-id>\scratch\add_chart.py) --
// leftover from some earlier session that used that other tool on this
// same machine, not part of this repo at all. It would only ever have
// worked on that one machine, for as long as that exact scratch file
// happened to still exist -- everywhere else, every add_excel_chart call
// failed outright (file not found). Replaced with a real, self-contained
// script generated inline, same pattern as write_excel/format_excel above
// (openpyxl.chart, written to a temp .py next to the target file, executed,
// cleaned up) -- no external file dependency at all.
async function addExcelChart(
  filePath: string,
  sheet: string,
  chartType: string,
  title: string,
  dataRange: string,
  theme?: DocumentTheme
): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) {
    throw new Error(`Cannot add chart to non-existent file: ${filePath}`);
  }

  const palette = DOCUMENT_THEME_PALETTES[resolveTheme(theme)];
  const chartClass = chartType === 'line' ? 'LineChart' : chartType === 'pie' ? 'PieChart' : 'BarChart';
  const scriptPath = path.join(path.dirname(filePath), 'add_excel_chart.py');
  const pyScript = `
import sys
import os
import openpyxl
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.chart.marker import Marker
from openpyxl.chart.data_source import NumDataSource, NumRef
from openpyxl.chart.series import DataPoint
from openpyxl.chart.text import RichText
from openpyxl.chart.shapes import GraphicalProperties
from openpyxl.drawing.line import LineProperties
from openpyxl.drawing.text import Paragraph, ParagraphProperties, CharacterProperties, Font as DrawingFont
from openpyxl.utils.cell import range_boundaries

# Real user report 2026-08-18 ("il faut que ça soit un vrai tableau de bord
# pro, les mêmes couleurs que Word et PDF"): add_excel_chart previously
# added a chart with zero styling at all -- openpyxl's own stock chart
# colors (a generic blue/orange/gray series palette baked into the XML
# schema's default theme), nothing to do with this app's own brand colors,
# a default size, no legend/gridline treatment. Every series/slice below now
# pulls from the SAME STAT_CARD_COLORS rotation Word/PDF/PowerPoint/write_
# excel's own KPI band already use, so a chart actually looks like it
# belongs to the same document set instead of a bare openpyxl default.
ACCENT = '${palette.accent}'
STAT_CARD_COLORS = ${JSON.stringify(palette.statColors)}
BODY_FONT = '${palette.bodyFont}'

def title_rich_text(text, color):
    cp = CharacterProperties(sz=1400, b=True, solidFill=color, latin=DrawingFont(typeface=BODY_FONT))
    pp = ParagraphProperties(defRPr=cp)
    return RichText(p=[Paragraph(pPr=pp, r=[])], bodyPr=None)

def style_axis(axis):
    if axis is None:
        return
    axis.majorGridlines = None
    axis.spPr = GraphicalProperties(ln=LineProperties(solidFill='D9D9D9'))
    axis.txPr = title_rich_text('', '475569')
    axis.txPr.p[0].pPr.defRPr = CharacterProperties(sz=900, solidFill='475569', latin=DrawingFont(typeface=BODY_FONT))

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}')
        sheet_name = '${sheet}'
        sheet = wb[sheet_name] if sheet_name and sheet_name in wb.sheetnames else wb.active

        chart = ${chartClass}()
        chart.title = '${title}'
        chart.title.tx.rich.p[0].pPr = ParagraphProperties(
            defRPr=CharacterProperties(sz=1300, b=True, solidFill=ACCENT, latin=DrawingFont(typeface=BODY_FONT))
        )
        chart.width = 18
        chart.height = 10
        chart.style = None

        # Real bug found live (real screenshot: a "Mois" column of month
        # names showed up as a THIRD series in the legend instead of the
        # x-axis category labels, and the axis itself just showed 1/2/3/4).
        # dataRange conventionally includes the label column (the natural
        # way to describe "here's my table", e.g. "A4:C8") -- but
        # add_data() with a range spanning that column treats EVERY column
        # as a data series, there is no automatic split. Standard Excel
        # convention (and the only sane one for a 3+ column dataRange):
        # the FIRST column is category labels, the rest are the real data
        # series -- split explicitly via set_categories() instead of
        # leaving that first column to be misread as another series.
        min_col, min_row, max_col, max_row = range_boundaries('${dataRange}')
        data = Reference(sheet, min_col=min_col + 1, min_row=min_row, max_col=max_col, max_row=max_row)
        chart.add_data(data, titles_from_data=True)
        categories = Reference(sheet, min_col=min_col, min_row=min_row + 1, max_col=min_col, max_row=max_row)
        chart.set_categories(categories)

        is_pie = '${chartType}' == 'pie'
        if is_pie:
            # A pie chart is one series with N categories -- color PER SLICE
            # (the conventional pie treatment) via individual DataPoints,
            # rather than one flat fill for the whole series.
            n_points = max_row - min_row
            series = chart.series[0]
            series.data_points = [
                DataPoint(idx=i, spPr=GraphicalProperties(solidFill=STAT_CARD_COLORS[i % len(STAT_CARD_COLORS)]))
                for i in range(n_points)
            ]
        else:
            for i, series in enumerate(chart.series):
                color = STAT_CARD_COLORS[i % len(STAT_CARD_COLORS)]
                series.graphicalProperties.solidFill = color
                series.graphicalProperties.line.solidFill = color
                if '${chartType}' == 'line':
                    series.graphicalProperties.line.width = 24000  # EMU, ~1.9pt
                    series.marker = Marker(symbol='circle', size=6)
                    series.marker.graphicalProperties = GraphicalProperties(solidFill=color, ln=LineProperties(solidFill='FFFFFF'))
                    series.smooth = False
            style_axis(getattr(chart, 'x_axis', None))
            style_axis(getattr(chart, 'y_axis', None))

        chart.legend.position = 'b'
        chart.legend.overlay = False

        # Anchored a couple columns to the right of the source data, level
        # with its first row -- keeps the chart from covering the numbers it
        # was built from without needing the caller to think about layout.
        # Real bug found live (real screenshot): a chart built from a
        # dataRange narrower than the sheet's REAL table (e.g. charting
        # only columns A:B of a 4-column table) used to anchor relative to
        # its OWN max_col alone -- landing squarely on top of the table's
        # remaining real columns (C, D...) that the chart never accounted
        # for. Anchored relative to whichever is wider, the chart's own
        # data or the sheet's actual used range, so it always lands clear
        # of every real column, not just the ones this one chart happens
        # to reference.
        anchor_col = max(max_col, sheet.max_column) + 2
        anchor_cell = sheet.cell(row=min_row, column=anchor_col).coordinate
        sheet.add_chart(chart, anchor_cell)

        # Same atomic-save fix as writeExcel's own wb.save (temp file +
        # os.replace, 2026-08-19) -- see its doc comment. This is the exact
        # tool a real transcript showed hitting the "repeated the same
        # action 3 times" stuck-loop over persistent EPERM locks.
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        wb.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `Added ${chartType} chart to ${sheet}`, existed, backupPath);
    return `Chart ${chartType} added successfully to ${filePath}. ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing add_excel_chart script: ${formatExecError(e)}`;
  }
}

// New capability, explicit request: matched against a real professional
// Excel dashboard example, which used a real conditional-formatting rule on
// its raw data sheet (not just static colors) -- something this app had no
// way to do at all before. openpyxl's formatting.rule module supports this
// natively (ColorScaleRule/DataBarRule/CellIsRule below), same "real
// openpyxl feature, not invented" approach as add_excel_chart.
async function addExcelConditionalFormatting(
  filePath: string,
  sheet: string,
  range: string,
  ruleType: string,
  options: Record<string, unknown>
): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) {
    throw new Error(`Cannot add conditional formatting to non-existent file: ${filePath}`);
  }
  const optionsJsonLiteral = toPythonJsonLiteral(options);
  const scriptPath = path.join(path.dirname(filePath), 'add_excel_cf.py');
  const pyScript = `
import sys
import os
import json
import base64
import openpyxl
from openpyxl.formatting.rule import ColorScaleRule, DataBarRule, CellIsRule
from openpyxl.styles import PatternFill

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}')
        sheet_name = '${sheet}'
        sheet = wb[sheet_name] if sheet_name and sheet_name in wb.sheetnames else wb.active
        opts = ${optionsJsonLiteral}
        rule_type = '${ruleType}'

        if rule_type == 'colorScale':
            mid_color = opts.get('midColor')
            if mid_color:
                rule = ColorScaleRule(
                    start_type='min', start_color=opts.get('minColor', 'F8696B').replace('#', ''),
                    mid_type='percentile', mid_value=50, mid_color=mid_color.replace('#', ''),
                    end_type='max', end_color=opts.get('maxColor', '63BE7B').replace('#', '')
                )
            else:
                rule = ColorScaleRule(
                    start_type='min', start_color=opts.get('minColor', 'F8696B').replace('#', ''),
                    end_type='max', end_color=opts.get('maxColor', '63BE7B').replace('#', '')
                )
        elif rule_type == 'dataBar':
            rule = DataBarRule(start_type='min', end_type='max', color=opts.get('color', '638EC6').replace('#', ''))
        elif rule_type == 'cellValue':
            fill_color = opts.get('fillColor', 'FFC7CE').replace('#', '')
            fill = PatternFill(start_color=fill_color, end_color=fill_color, fill_type='solid')
            operator = opts.get('operator', 'greaterThan')
            values = [str(opts.get('value', 0))]
            if operator == 'between':
                values.append(str(opts.get('value2', 0)))
            rule = CellIsRule(operator=operator, formula=values, fill=fill)
        else:
            print(f"Error: unknown rule type {rule_type}")
            sys.exit(1)

        sheet.conditional_formatting.add('${range}', rule)
        # Same atomic-save fix as writeExcel's own wb.save (temp file +
        # os.replace, 2026-08-19) -- see its doc comment. This is the other
        # tool a real transcript showed hitting persistent EPERM locks.
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        wb.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `Added conditional formatting (${ruleType}) to ${range} in ${sheet || 'active sheet'}`, existed, backupPath);
    return `Conditional formatting (${ruleType}) applied to ${range} in "${filePath}". ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing add_excel_conditional_formatting script: ${formatExecError(e)}`;
  }
}

// Deliberately never actually injects a working macro into the .xlsm --
// see this tool's own description (tool-definitions.ts) for the two real
// reasons: no headless way to compile/embed VBA without Excel itself, and
// (independent of feasibility) VBA-macro injection into Office files is a
// well-known malware delivery technique this app doesn't build general
// unsupervised capability for. The returned message is written to read as
// an honest "here's the code, you paste it in yourself" result, not a
// success claim, so the model can't reasonably summarize this as "the
// macro has been added" to the user.
async function addExcelMacro(filePath: string, macroCode: string, moduleName: string): Promise<string> {
  const macroPath = filePath.replace('.xlsx', '.vba').replace('.xlsm', '.vba');
  await fs.writeFile(macroPath, `' Module: ${moduleName}\n\n${macroCode}`);
  return (
    `This did NOT add the macro to "${path.basename(filePath)}" -- there is no headless way to compile/embed a ` +
    `real VBA macro into an Excel file. The macro source code was saved as a separate text file instead: ` +
    `"${macroPath}". Tell the user to open the Excel file, press Alt+F11 to open the VBA editor, and paste the ` +
    `code from that file into module "${moduleName}" themselves.`
  );
}

// Same honesty fix as addExcelMacro just above, different reason: Power
// Query's on-disk storage (the compressed "DataMashup" binary part inside
// .xlsx) is an undocumented Microsoft format -- reimplementing it is a real
// reverse-engineering project, not a security concern like VBA above.
async function addExcelPowerQuery(filePath: string, queryName: string, mCode: string): Promise<string> {
  const pqPath = filePath.replace('.xlsx', '.m');
  await fs.writeFile(pqPath, `// Power Query: ${queryName}\n\n${mCode}`);
  return (
    `This did NOT add the query to "${path.basename(filePath)}" -- Power Query's storage format inside .xlsx isn't ` +
    `documented, so it can't be written directly. The M code was saved as a separate text file instead: "${pqPath}". ` +
    `Tell the user to open the Excel file, go to Data > Get Data > Launch Power Query Editor > Advanced Editor, ` +
    `and paste the code from that file into a new query named "${queryName}" themselves.`
  );
}

// 2026-08-20, explicit user request: write_excel can implicitly CREATE a
// new sheet (passing a sheet name that doesn't exist yet), but nothing
// existed to delete or rename one -- a real, confirmed gap (format_excel
// only touches cell/range styling, nothing sheet-level).
async function deleteExcelSheet(filePath: string, sheetName: string): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) return `Cannot edit: "${filePath}" doesn't exist yet.`;
  if (!sheetName.trim()) return `Refused: "sheet" was empty -- specify which sheet to delete.`;

  const sheetNameLiteral = toPythonJsonLiteral(sheetName);
  const scriptPath = path.join(path.dirname(filePath), 'delete_excel_sheet.py');
  const pyScript = `
import sys
import os
import json
import base64
import openpyxl

SHEET_NAME = ${sheetNameLiteral}

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}')
        if SHEET_NAME not in wb.sheetnames:
            print(f"Error: no sheet named {SHEET_NAME!r} -- real sheets in this file: {wb.sheetnames}")
            sys.exit(1)
        if len(wb.sheetnames) <= 1:
            print("Error: refusing to delete the only sheet left in the file -- a workbook can't have zero sheets. Delete the file instead if that's really the goal.")
            sys.exit(1)
        wb.remove(wb[SHEET_NAME])
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        wb.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `Suppression de la feuille "${sheetName}" de ${path.basename(filePath)}`, existed, backupPath);
    return `Sheet "${sheetName}" removed from "${filePath}" -- other sheets untouched. ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing delete_excel_sheet script: ${formatExecError(e)}`;
  }
}

async function renameExcelSheet(filePath: string, sheetName: string, newName: string): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  if (!existed) return `Cannot edit: "${filePath}" doesn't exist yet.`;
  if (!sheetName.trim() || !newName.trim()) {
    return `Refused: both "sheet" (the current name) and "newName" (the new name) are required and must be non-empty.`;
  }

  const sheetNameLiteral = toPythonJsonLiteral(sheetName);
  const newNameLiteral = toPythonJsonLiteral(newName);
  const scriptPath = path.join(path.dirname(filePath), 'rename_excel_sheet.py');
  const pyScript = `
import sys
import os
import json
import base64
import re
import openpyxl

SHEET_NAME = ${sheetNameLiteral}
NEW_NAME = ${newNameLiteral}

# 2026-08-20, explicit user directive after this tool's first version only
# WARNED about this instead of fixing it: "si on modifie le nom de la page
# il faut que l'on modifie les formules qui dependent pour que ca ne casse
# pas". A cross-sheet formula reference to the OLD name would otherwise
# silently break (#REF! in real Excel) once the sheet no longer has that
# name. Confirmed live (throwaway test) that openpyxl's own ws.title
# setter does NOT rewrite other sheets' formulas -- this has to be done
# by hand, carefully, to avoid a real false-positive risk: a naive
# substring replace of "OldName!" could also match INSIDE an unrelated
# longer reference like "BigOldName!" if not boundary-checked.
def is_bare_safe(name):
    return re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', name) is not None

def quoted_form(name):
    return "'" + name.replace("'", "''") + "'"

def target_ref(name):
    return name if is_bare_safe(name) else quoted_form(name)

def rewrite_formula(formula, old_name, new_name):
    new_ref = target_ref(new_name)
    # Quoted old name is unambiguous on its own (the quote characters ARE
    # the boundary) -- always safe to replace regardless of what old_name
    # contains.
    updated = formula.replace(quoted_form(old_name) + '!', new_ref + '!')
    # Bare old name: only replace when NOT preceded by another identifier
    # character, so renaming "Q1" can never corrupt an unrelated "BigQ1!"
    # reference elsewhere in the same formula.
    updated = re.sub(r'(?<![A-Za-z0-9_])' + re.escape(old_name) + r'!', new_ref + '!', updated)
    return updated

def main():
    try:
        wb = openpyxl.load_workbook(r'${filePath}')
        if SHEET_NAME not in wb.sheetnames:
            print(f"Error: no sheet named {SHEET_NAME!r} -- real sheets in this file: {wb.sheetnames}")
            sys.exit(1)
        if NEW_NAME in wb.sheetnames and NEW_NAME != SHEET_NAME:
            print(f"Error: a sheet named {NEW_NAME!r} already exists in this file -- pick a different name.")
            sys.exit(1)
        # Excel sheet names have real, enforced constraints (max 31 chars,
        # none of : \\\\ / ? * [ ]) -- openpyxl raises its own clear error
        # for these, just let it propagate to the except block below rather
        # than duplicating that validation here.
        wb[SHEET_NAME].title = NEW_NAME

        updated_count = 0
        updated_sheets = set()
        for ws in wb.worksheets:
            for row in ws.iter_rows():
                for cell in row:
                    if isinstance(cell.value, str) and cell.value.startswith('='):
                        new_formula = rewrite_formula(cell.value, SHEET_NAME, NEW_NAME)
                        if new_formula != cell.value:
                            cell.value = new_formula
                            updated_count += 1
                            updated_sheets.add(ws.title)

        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        wb.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
        print(f"UPDATED_FORMULAS:{updated_count}:{len(updated_sheets)}")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`);
    await fs.unlink(scriptPath).catch(() => {});
    await recordFileCheckpoint(filePath, `Renommage de la feuille "${sheetName}" en "${newName}" dans ${path.basename(filePath)}`, existed, backupPath);
    const match = /^UPDATED_FORMULAS:(\d+):(\d+)$/m.exec(stdout);
    const formulaCount = match ? parseInt(match[1], 10) : 0;
    const sheetCount = match ? parseInt(match[2], 10) : 0;
    const formulaNote =
      formulaCount > 0
        ? ` ${formulaCount} formule(s) référençant l'ancien nom dans ${sheetCount} autre(s) feuille(s) ont été mises à jour pour pointer vers le nouveau nom.`
        : '';
    return `Sheet "${sheetName}" renamed to "${newName}" in "${filePath}".${formulaNote} ${undoCheckpointNote(existed, backupPath)}`;
  } catch (e) {
    await fs.unlink(scriptPath).catch(() => {});
    return `Error executing rename_excel_sheet script: ${formatExecError(e)}`;
  }
}

// Was a stub that returned a canned "should process this directly" message
// and never actually read anything -- found live 2026-08-14 while the model
// tried to use it on a real PDF and got nothing useful back. Delegates to
// the one real implementation (agent/tools.ts, used by the main agent's
// read_file) instead of maintaining a second one here: real PDF/.docx/Office
// text extraction, and an honest refusal for images (tells the user to
// attach it directly in the chat for real vision, rather than claiming OCR
// that doesn't exist).
async function readDocumentText(filePath: string): Promise<string> {
  return await readDocumentTextReal(filePath);
}

function isReadOnlyOfficeTool(name: string): boolean {
  return name === 'read_excel' || name === 'read_document_text' || name === 'evaluate_excel_formulas' || name === 'preview_office_file';
}

// Real bug found live 2026-08-19, DB-forensics on a real transcript: the
// SAME model-side output corruption already confirmed in
// [[project_office_subagent]]'s own log (garbled `<|...|>` tokens bleeding
// into STRING VALUES) turns out to also corrupt JSON KEY NAMES -- a whole
// create_powerpoint call had `title`/`content`/`icon` on EVERY slide sent
// as `titleHorn`/`contents`/`iconH` instead (and separately, the same
// call's own add_excel_chart used `titleH` for `title`). Since these
// corrupted keys don't match the real schema at all, every downstream
// `s.get('title', '')`-style read silently fell back to its default --
// the whole deck rendered with no titles, no content, no icons at all
// ("rien n'est visible"), not because anything was actually EMPTY, but
// because the real values were sitting under a key nothing ever looked at.
// Unlike the earlier VALUE-corruption case (rejected as unsafe to
// auto-repair, see the 19th round's own note -- the exact number of real
// quote characters bundled inside that garbage was inconsistent), THIS
// corruption shape is a clean, bounded pattern: the real key name plus a
// random suffix appended (title->titleHorn, content->contents,
// icon->iconH) -- recoverable with high confidence via a simple prefix
// check, not a guess. Applied recursively (slides/stats/sections are
// nested arrays of objects, and the corruption hit every one of them) to
// a small, deliberately narrow set of short, single-word field names most
// exposed to this exact failure shape -- not applied broadly to every
// possible key, to keep the risk of a false match low.
const KEY_RECOVERY_CANDIDATES = ['title', 'content', 'icon', 'subtitle', 'text', 'label', 'value'];
function recoverCorruptedKeys(value: unknown, depth = 0): unknown {
  if (depth > 6) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = recoverCorruptedKeys(value[i], depth + 1);
    return value;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    for (const expected of KEY_RECOVERY_CANDIDATES) {
      if (expected in record) continue;
      // Real bug found live 2026-08-19 while testing the icon-inference
      // fix: this prefix match is meant for genuinely CORRUPTED model
      // output (e.g. "iconH"/"titleHorn") -- but this app's OWN code adds
      // internal derived fields onto these same objects later in the same
      // request (backgroundImagePath, see resolveSlideBackgroundImages),
      // and the older "iconPath" field this was written against also
      // happened to prefix-match "icon". Harmless within
      // a single real call (this function only ever runs once, before
      // those fields exist) -- caught here only because a test harness
      // reused the same JS object reference across two separate calls,
      // letting a stale iconPath survive to get wrongly "recovered" into
      // `icon` on the second one. Still worth excluding outright: a key
      // ending in "Path" is never something a model emits or corrupts into,
      // only ever this app's own bookkeeping, so it should never be a
      // valid recovery source for anything.
      const candidates = keys.filter(
        (k) =>
          k !== expected &&
          k.length > expected.length &&
          k.toLowerCase().startsWith(expected.toLowerCase()) &&
          !k.toLowerCase().endsWith('path')
      );
      if (candidates.length === 1) record[expected] = record[candidates[0]];
    }
    for (const k of Object.keys(record)) record[k] = recoverCorruptedKeys(record[k], depth + 1);
    return record;
  }
  return value;
}

export async function runOfficeAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  recoverCorruptedKeys(args);
  // Bug found live (real EPERM crash): a tool called with NO `path` had
  // String(args.path ?? '') silently become '', and resolveInWorkspace('',
  // category) took the bare-filename category-redirect branch -- resolved
  // to the bare CATEGORY FOLDER itself (path.join(rucheCategoryPath, '') is
  // just rucheCategoryPath), not a file inside it. The write tool then ran
  // with the *folder* as its own "file path", and its own checkpoint step
  // tried to back up "the existing file" there, i.e. copy the folder to
  // "office.bak" -- which fs.copyFile cannot do (EPERM), surfacing a
  // confusing filesystem error instead of a clear "you forgot the path"
  // refusal. Refused explicitly, before ever resolving a path.
  if (!isReadOnlyOfficeTool(name) && !String(args.path ?? '').trim()) {
    return `Refused: "path" is required and was empty for ${name} -- specify a real filename (e.g. "rapport.pdf"), not omitted.`;
  }
  // read_excel/read_document_text are pure reads -- same bug as
  // read_file/extract_text_from_image (agent/tools.ts), same fix: a bare
  // filename must check the workspace (where an uploaded attachment
  // actually lands) before falling back to Ruche, not redirect into Ruche
  // unconditionally the way a WRITE (a brand-new file with nowhere
  // specified) correctly does. Every other tool below still resolves via
  // the normal category redirect -- they're all writes.
  const isReadOnly = isReadOnlyOfficeTool(name);
  const filePath = isReadOnly
    ? resolveExistingFileForRead(workspaceDir, String(args.path ?? ''))
    : resolveInWorkspace(workspaceDir, String(args.path ?? ''), 'office');

  if (name === 'read_excel') {
    return await readExcel(filePath, args.sheet ? String(args.sheet) : undefined);
  }

  if (name === 'evaluate_excel_formulas') {
    const cells = Array.isArray(args.cells) ? (args.cells as unknown[]).map((c) => String(c)) : undefined;
    return await evaluateExcelFormulas(filePath, args.sheet ? String(args.sheet) : undefined, cells);
  }

  if (name === 'preview_office_file') {
    return await previewOfficeFile(filePath, workspaceDir);
  }

  if (name === 'write_excel') {
    const cells = Array.isArray(args.cells)
      ? args.cells.map((cell: any) => {
          return {
            address: String(cell.address ?? ''),
            value: coerceExcelValue(String(cell.value ?? '')),
            style: cell.style as ExcelCellStyle | undefined
          };
        })
      : [];
    return await writeExcel(filePath, args.sheet ? String(args.sheet) : undefined, cells, {
      columnWidths: args.column_widths as Record<string, number> | undefined,
      autoFitColumns: typeof args.auto_fit_columns === 'boolean' ? args.auto_fit_columns : undefined,
      theme: (args.style as { theme?: unknown } | undefined)?.theme as DocumentTheme | undefined,
      title: args.title ? String(args.title) : undefined,
      kpis: Array.isArray(args.kpis)
        ? (args.kpis as unknown[])
            .filter((k): k is Record<string, unknown> => Boolean(k) && typeof k === 'object')
            .map((k) => ({
              value: k.value !== undefined ? String(k.value) : undefined,
              label: k.label !== undefined ? String(k.label) : undefined,
              icon: typeof k.icon === 'string' ? k.icon : undefined
            }))
        : undefined
    });
  }

  // Bug found live 2026-08-14: both of these were fully implemented
  // (createWordDocument/createPdfDocument below), fully declared in
  // tool-definitions.ts, and listed in OFFICE_APP_TOOL_NAMES -- but never
  // actually wired into this dispatcher, so every real call to either one
  // fell straight through to the "Unknown Office tool" throw at the bottom.
  // Confirmed nothing else in the codebase called these functions either
  // (agent/tools.ts has a dead docx import and an orphaned "generates a
  // Word document" comment with no function under it, from before this
  // logic moved here) -- so this feature has been completely unreachable,
  // silently, since the office subagent split.
  if (name === 'create_word_document') {
    return await createWordDocument(
      filePath,
      String(args.title ?? ''),
      (args.sections as DocSection[]) ?? [],
      args.style as WordDocStyle | undefined,
      args.subtitle ? String(args.subtitle) : undefined
    );
  }
  if (name === 'create_pdf_document') {
    return await createPdfDocument(
      filePath,
      String(args.title ?? ''),
      (args.sections as DocSection[]) ?? [],
      (args.style as { theme?: unknown } | undefined)?.theme as DocumentTheme | undefined,
      args.subtitle ? String(args.subtitle) : undefined
    );
  }
  if (name === 'append_word_document') {
    return await appendWordDocument(filePath, (args.sections as DocSection[]) ?? []);
  }
  if (name === 'edit_word_document') {
    return await editWordDocument(filePath, String(args.find ?? ''), String(args.replace ?? ''));
  }

  if (name === 'format_excel') {
    return await formatExcel(filePath, args);
  }

    if (name === 'add_excel_chart') {
    // Real bug found live (real screenshot): a chart literally titled
    // "undefined" -- the model sent a wrong/misspelled field name for the
    // title ("titleH" instead of "title") this one time, and `String()` on
    // a genuinely missing value stringifies to the word "undefined" rather
    // than an empty string. Falls back to a plain, honest generic label
    // instead of ever showing that JS artifact to the user.
    const chartTitle = typeof args.title === 'string' && args.title.trim() ? args.title : 'Graphique';
    return await addExcelChart(
      filePath,
      String(args.sheet),
      String(args.chartType),
      chartTitle,
      String(args.dataRange),
      args.theme as DocumentTheme | undefined
    );
  }
  if (name === 'add_excel_conditional_formatting') {
    return await addExcelConditionalFormatting(
      filePath,
      String(args.sheet ?? ''),
      String(args.range ?? ''),
      String(args.ruleType ?? ''),
      (args.options as Record<string, unknown> | undefined) ?? {}
    );
  }
  if (name === 'add_excel_macro') {
    return await addExcelMacro(filePath, String(args.macroCode), String(args.moduleName));
  }
  if (name === 'delete_excel_sheet') {
    return await deleteExcelSheet(filePath, String(args.sheet ?? ''));
  }
  if (name === 'rename_excel_sheet') {
    return await renameExcelSheet(filePath, String(args.sheet ?? ''), String(args.newName ?? ''));
  }
  
  if (name === 'create_powerpoint') {
    const rawSlides = Array.isArray(args.slides) ? args.slides : [];
    if (!rawSlides.length) return 'No slides provided.';
    const pptTheme = resolveTheme((args.style as { theme?: unknown } | undefined)?.theme);
    const { existed, backupPath } = await checkpointExistingFile(filePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const slideImagesDir = path.join(workspaceDir, '_ppt_slides');
    let imagePaths: string[] = [];
    try {
      imagePaths = await renderSlidesToImages(pptTheme, rawSlides, slideImagesDir, workspaceDir);
    } catch (e) {
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      return `Error rendering PowerPoint slides: ${e instanceof Error ? e.message : String(e)}`;
    }
    const templatePath = pptTemplatePath(pptTheme);
    const scriptPath = path.join(workspaceDir, 'create_ppt_from_images.py');
    const pyScript = `
import sys
import os
from pptx import Presentation

def main():
    try:
        prs = Presentation(r'${templatePath}')
        blank_layout = prs.slide_layouts[6]
        image_paths = ${JSON.stringify(imagePaths)}
        for img_path in image_paths:
            slide = prs.slides.add_slide(blank_layout)
            slide.shapes.add_picture(img_path, 0, 0, prs.slide_width, prs.slide_height)
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        prs.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
    await fs.writeFile(scriptPath, pyScript, 'utf8');
    try {
      await execAsync(`python "${scriptPath}"`, { cwd: workspaceDir });
      await fs.unlink(scriptPath).catch(() => {});
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      await recordFileCheckpoint(
        filePath,
        `${existed ? 'Régénération' : 'Création'} de ${path.basename(filePath)} (${rawSlides.length} diapositive(s), thème ${pptTheme})`,
        existed,
        backupPath
      );
      return (
        `${existed ? 'Regenerated' : 'Created'} "${filePath}" with ${rawSlides.length} slide(s) using the "${pptTheme}" theme. ` +
        undoCheckpointNote(existed, backupPath)
      );
    } catch (e) {
      await fs.unlink(scriptPath).catch(() => {});
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      return `Error executing create_powerpoint script: ${formatExecError(e)}`;
    }
  }

  if (name === 'append_powerpoint') {
    const rawSlides = Array.isArray(args.slides) ? args.slides : [];
    if (!rawSlides.length) return 'No slides provided.';
    const { existed, backupPath } = await checkpointExistingFile(filePath);
    if (!existed) return `Cannot append: "${filePath}" doesn't exist yet. Use create_powerpoint to create it first.`;
    const pptTheme = resolveTheme(args.theme);
    const slideImagesDir = path.join(workspaceDir, '_ppt_slides_append');
    let imagePaths: string[] = [];
    // 2026-08-19: the new page-number footer (buildSlideHtml) needs the
    // REAL final total (existing slides + this batch) to number correctly
    // -- without this, appended slides would count as if they were their
    // own brand-new 1-based deck instead of continuing the existing one.
    // Best-effort: a count failure just falls back to this batch's own
    // length (renderSlidesToImages' own default), i.e. numbering restarts
    // rather than the whole append failing over a cosmetic footer.
    let existingSlideCount = 0;
    const countScriptPath = path.join(workspaceDir, 'count_ppt_slides.py');
    try {
      await fs.writeFile(
        countScriptPath,
        `from pptx import Presentation\nprint(len(Presentation(r'${filePath}').slides))\n`,
        'utf8'
      );
      const { stdout } = await execAsync(`python "${countScriptPath}"`, { cwd: workspaceDir });
      existingSlideCount = parseInt(stdout.trim(), 10) || 0;
    } catch {
      existingSlideCount = 0;
    } finally {
      await fs.unlink(countScriptPath).catch(() => {});
    }
    try {
      // startIndex must be the REAL existing slide count, not just "any
      // non-zero value" -- idx===0 still only needs to be avoided so the
      // cover treatment never applies to an appended slide (see
      // renderSlidesToImages' own doc comment), but idx is now also the
      // page number's absolute position (buildSlideHtml). A first fix here
      // hardcoded startIndex=1 (satisfies the idx!==0 guard) and got the
      // guard right but the page number wrong -- verified live: a slide
      // appended after 3 existing ones showed "2 / 4" instead of "4 / 4".
      // Falls back to 1 (old behavior, guard-only) if the count script
      // above failed, same best-effort spirit as totalSlidesOverride below.
      imagePaths = await renderSlidesToImages(
        pptTheme,
        rawSlides,
        slideImagesDir,
        workspaceDir,
        existingSlideCount > 0 ? existingSlideCount : 1,
        existingSlideCount > 0 ? existingSlideCount + rawSlides.length : undefined
      );
    } catch (e) {
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      return `Error rendering PowerPoint slides: ${e instanceof Error ? e.message : String(e)}`;
    }
    const scriptPath = path.join(workspaceDir, 'append_ppt_from_images.py');
    const pyScript = `
import sys
import os
from pptx import Presentation

def main():
    try:
        prs = Presentation(r'${filePath}')
        blank_layout = prs.slide_layouts[6]
        image_paths = ${JSON.stringify(imagePaths)}
        for img_path in image_paths:
            slide = prs.slides.add_slide(blank_layout)
            slide.shapes.add_picture(img_path, 0, 0, prs.slide_width, prs.slide_height)
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        prs.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
    await fs.writeFile(scriptPath, pyScript, 'utf8');
    try {
      await execAsync(`python "${scriptPath}"`, { cwd: workspaceDir });
      await fs.unlink(scriptPath).catch(() => {});
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      await recordFileCheckpoint(filePath, `Ajout de ${rawSlides.length} diapositive(s) à ${path.basename(filePath)}`, existed, backupPath);
      // 2026-08-20, found live while verifying the new edit/remove tools:
      // every slide's page-number footer is BAKED INTO its own static
      // image at render time (see buildSlideHtml), so the slides that
      // already existed before this append still show their OLD total --
      // there is no way to retroactively fix a number burned into a
      // picture without re-rendering that slide from its ORIGINAL
      // content, which isn't kept anywhere once a slide is rendered. Told
      // honestly rather than silently shipping a deck with a wrong "3/3"
      // sitting next to a real "4/5".
      const pageNumberCaveat =
        existingSlideCount > 0
          ? ' Note: the page-number footer on the slides that already existed still shows the OLD total -- only the newly added slides have the correct up-to-date count.'
          : '';
      return (
        `Added ${rawSlides.length} slide(s) to "${filePath}" -- existing slides untouched.${pageNumberCaveat} ` +
        undoCheckpointNote(existed, backupPath)
      );
    } catch (e) {
      await fs.unlink(scriptPath).catch(() => {});
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      return `Error executing append_powerpoint script: ${formatExecError(e)}`;
    }
  }

  if (name === 'edit_powerpoint_slide') {
    const { existed } = await checkpointExistingFile(filePath);
    if (!existed) return `Cannot edit: "${filePath}" doesn't exist yet.`;
    const slideNumber = Number(args.slideNumber);
    if (!Number.isInteger(slideNumber) || slideNumber < 1) {
      return `Refused: "slideNumber" must be a real 1-based slide number (e.g. 3 for the third slide), got ${JSON.stringify(args.slideNumber)}.`;
    }
    const pptTheme = resolveTheme(args.theme);
    // Same existing-slide-count pre-check append_powerpoint already uses
    // (both to validate slideNumber is actually in range before touching
    // anything, and because the page-number footer needs the real total).
    let existingSlideCount = 0;
    const countScriptPath = path.join(workspaceDir, 'count_ppt_slides_edit.py');
    try {
      await fs.writeFile(countScriptPath, `from pptx import Presentation\nprint(len(Presentation(r'${filePath}').slides))\n`, 'utf8');
      const { stdout } = await execAsync(`python "${countScriptPath}"`, { cwd: workspaceDir });
      existingSlideCount = parseInt(stdout.trim(), 10) || 0;
    } catch {
      existingSlideCount = 0;
    } finally {
      await fs.unlink(countScriptPath).catch(() => {});
    }
    if (existingSlideCount > 0 && slideNumber > existingSlideCount) {
      return `Refused: "${filePath}" only has ${existingSlideCount} slide(s) -- slideNumber ${slideNumber} doesn't exist. Use append_powerpoint to add a new slide instead.`;
    }
    const { backupPath } = await checkpointExistingFile(filePath);
    const slideImagesDir = path.join(workspaceDir, '_ppt_slide_edit');
    let imagePaths: string[] = [];
    try {
      // The slide being replaced keeps its own real 0-based position
      // (slideNumber - 1) for both the cover-treatment guard and the page-
      // number footer -- editing slide 1 legitimately IS the cover, unlike
      // append's own always-non-zero startIndex.
      imagePaths = await renderSlidesToImages(
        pptTheme,
        [args],
        slideImagesDir,
        workspaceDir,
        slideNumber - 1,
        existingSlideCount > 0 ? existingSlideCount : undefined
      );
    } catch (e) {
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      return `Error rendering PowerPoint slide: ${e instanceof Error ? e.message : String(e)}`;
    }
    const scriptPath = path.join(workspaceDir, 'edit_ppt_slide.py');
    const pyScript = `
import sys
import os
from pptx import Presentation

def main():
    try:
        prs = Presentation(r'${filePath}')
        idx = ${slideNumber - 1}
        if idx >= len(prs.slides):
            print(f"Error: slide {idx + 1} doesn't exist (file has {len(prs.slides)} slide(s))")
            sys.exit(1)
        slide = prs.slides[idx]
        # Every slide is one full-bleed picture (see buildSlideHtml/
        # renderSlidesToImages' own doc comments) -- "editing" it means
        # dropping whatever shape(s) are there now and adding the freshly
        # rendered replacement at the same full-slide position.
        for shape in list(slide.shapes):
            sp = shape._element
            sp.getparent().remove(sp)
        slide.shapes.add_picture(r'${imagePaths[0]}', 0, 0, prs.slide_width, prs.slide_height)
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        prs.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
    await fs.writeFile(scriptPath, pyScript, 'utf8');
    try {
      await execAsync(`python "${scriptPath}"`, { cwd: workspaceDir });
      await fs.unlink(scriptPath).catch(() => {});
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      await recordFileCheckpoint(filePath, `Modification de la diapositive ${slideNumber} de ${path.basename(filePath)}`, true, backupPath);
      return `Slide ${slideNumber} of "${filePath}" replaced -- other slides untouched. ${undoCheckpointNote(true, backupPath)}`;
    } catch (e) {
      await fs.unlink(scriptPath).catch(() => {});
      await fs.rm(slideImagesDir, { recursive: true, force: true }).catch(() => {});
      return `Error executing edit_powerpoint_slide script: ${formatExecError(e)}`;
    }
  }

  if (name === 'remove_powerpoint_slide') {
    const { existed } = await checkpointExistingFile(filePath);
    if (!existed) return `Cannot edit: "${filePath}" doesn't exist yet.`;
    const slideNumber = Number(args.slideNumber);
    if (!Number.isInteger(slideNumber) || slideNumber < 1) {
      return `Refused: "slideNumber" must be a real 1-based slide number, got ${JSON.stringify(args.slideNumber)}.`;
    }
    const { backupPath } = await checkpointExistingFile(filePath);
    const scriptPath = path.join(workspaceDir, 'remove_ppt_slide.py');
    const pyScript = `
import sys
import os
from pptx import Presentation

def main():
    try:
        prs = Presentation(r'${filePath}')
        idx = ${slideNumber - 1}
        total = len(prs.slides)
        if idx >= total:
            print(f"Error: slide ${slideNumber} doesn't exist (file has {total} slide(s))")
            sys.exit(1)
        if total <= 1:
            print("Error: refusing to remove the only slide left in the file -- a presentation can't have zero slides. Delete the file instead if that's really the goal.")
            sys.exit(1)
        # python-pptx has no high-level delete_slide() -- the documented
        # recipe is dropping the slide's id from the presentation's own
        # slide-id list directly (this only unlinks it from the shown
        # sequence; the underlying part becomes orphaned and unused,
        # which python-pptx tolerates fine on save/reopen).
        xml_slides = prs.slides._sldIdLst
        slides = list(xml_slides)
        xml_slides.remove(slides[idx])
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        prs.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
    await fs.writeFile(scriptPath, pyScript, 'utf8');
    try {
      await execAsync(`python "${scriptPath}"`, { cwd: workspaceDir });
      await fs.unlink(scriptPath).catch(() => {});
      await recordFileCheckpoint(filePath, `Suppression de la diapositive ${slideNumber} de ${path.basename(filePath)}`, true, backupPath);
      // Same page-number-is-baked-into-a-static-image caveat as
      // append_powerpoint's own (see its doc comment) -- removing a slide
      // changes the real total, but every OTHER slide's footer still
      // shows the count from before this removal.
      return (
        `Slide ${slideNumber} removed from "${filePath}" -- remaining slides shifted up, other slides untouched. ` +
        `Note: the page-number footer on the remaining slides still shows the OLD total/position from before this removal. ` +
        undoCheckpointNote(true, backupPath)
      );
    } catch (e) {
      await fs.unlink(scriptPath).catch(() => {});
      return `Error executing remove_powerpoint_slide script: ${formatExecError(e)}`;
    }
  }

  if (name === 'format_powerpoint') {
    // 2026-08-19: PowerPoint slides are now rendered as full-slide images
    // (see buildSlideHtml's own doc comment for why) -- there is no
    // editable text run left to recolor/bold in place anymore. Honest
    // message instead of a silent no-op or a crash: the model should
    // regenerate the slide via create_powerpoint/append_powerpoint with
    // the desired styling set from the start instead.
    return (
      'format_powerpoint is not available -- PowerPoint slides are now rendered as flat images for reliable, ' +
      'always-correct layout, so there is no editable text run to restyle in place. To change how a slide looks, ' +
      'regenerate it via create_powerpoint (or append_powerpoint) with titleColor/titleBold/bodyColor set on that ' +
      'slide from the start.'
    );
  }

  if (name === 'format_word') {
    const pIdx = Number(args.paragraphIndex) || 0;
    const bold = args.bold === true ? 'True' : 'False';
    const fontColor = args.fontColor ? String(args.fontColor).replace('#', '') : '';
    
    const pyScript = `
import sys
import os
from docx import Document
from docx.shared import RGBColor

def main():
    try:
        doc = Document(r'${filePath}')
        if ${pIdx} >= len(doc.paragraphs):
            print("Paragraph index out of bounds")
            sys.exit(1)
            
        p = doc.paragraphs[${pIdx}]
        for run in p.runs:
            if ${bold} == True:
                run.bold = True
            if '${fontColor}':
                run.font.color.rgb = RGBColor.from_string('${fontColor}')

        # Same atomic-save fix as writeExcel's own wb.save (temp file +
        # os.replace, 2026-08-19) -- see its doc comment.
        _tmp_save_path = r'${filePath}' + f'.tmp{os.getpid()}'
        doc.save(_tmp_save_path)
        for _save_attempt in range(1, 10):
            try:
                os.replace(_tmp_save_path, r'${filePath}')
                break
            except PermissionError:
                if _save_attempt >= 9:
                    try:
                        os.remove(_tmp_save_path)
                    except OSError:
                        pass
                    raise
                import time
                time.sleep(min(0.4 * _save_attempt, 2.0))
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
    const scriptPath = `${workspaceDir}\\format_word.py`;
    await fs.writeFile(scriptPath, pyScript, 'utf8');
    const { existed, backupPath } = await checkpointExistingFile(filePath);
    if (!existed) return 'Cannot format a non-existent Word file.';
    try {
      const { stdout: result } = await execAsync(`python "${scriptPath}"`, { cwd: workspaceDir });
      await fs.unlink(scriptPath).catch(() => {});
      return `Word document formatted.\nOutput: ${result}\n${backupPath ? 'Checkpoint saved.' : ''}`;
    } catch (e) {
      await fs.unlink(scriptPath).catch(() => {});
      return `Error executing format_word script: ${formatExecError(e)}`;
    }
  }

  if (name === 'add_pdf_overlay') {
    const text = String(args.text ?? '');
    const pageIdx = Number(args.pageIndex) || 0;
    const x = Number(args.x) || 100;
    const y = Number(args.y) || 100;
    
    const pyScript = `
import sys
import os
from PyPDF2 import PdfReader, PdfWriter
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import letter
import io

def main():
    try:
        packet = io.BytesIO()
        can = canvas.Canvas(packet, pagesize=letter)
        can.setFillColorRGB(1, 0, 0)
        can.setFont("Helvetica-Bold", 40)
        can.drawString(${x}, ${y}, r'''${text}''')
        can.save()
        packet.seek(0)
        new_pdf = PdfReader(packet)
        
        reader = PdfReader(r'${filePath}')
        writer = PdfWriter()
        
        page_idx = int(${pageIdx})
        for i, page in enumerate(reader.pages):
            if page_idx == -1 or i == page_idx:
                page.merge_page(new_pdf.pages[0])
            writer.add_page(page)
            
        with open(r'${filePath}', "wb") as f:
            writer.write(f)
            
        print("Success")
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
    const scriptPath = `${workspaceDir}\\overlay_pdf.py`;
    await fs.writeFile(scriptPath, pyScript, 'utf8');
    const { existed, backupPath } = await checkpointExistingFile(filePath);
    if (!existed) return 'Cannot overlay a non-existent PDF file.';
    try {
      const { stdout: result } = await execAsync(`python "${scriptPath}"`, { cwd: workspaceDir });
      await fs.unlink(scriptPath).catch(() => {});
      return `PDF overlay applied.\nOutput: ${result}\n${backupPath ? 'Checkpoint saved.' : ''}`;
    } catch (e) {
      await fs.unlink(scriptPath).catch(() => {});
      return `Error executing add_pdf_overlay script: ${formatExecError(e)}`;
    }
  }

  if (name === 'add_excel_power_query') {
    return await addExcelPowerQuery(filePath, String(args.queryName), String(args.mCode));
  }
  if (name === 'read_document_text') {
    return await readDocumentText(filePath);
  }

  throw new Error(`Unknown Office tool: ${name}`);
}