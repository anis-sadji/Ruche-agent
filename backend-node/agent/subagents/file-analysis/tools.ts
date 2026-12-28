import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { exec } from 'child_process';
import util from 'util';

const execAsync = util.promisify(exec);
const PY_EXEC_OPTS = { maxBuffer: 40 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } };

// Same pattern as seo/scraping/pricing tools.ts -- a rejected execAsync only
// puts the real Python traceback on the error object's own stdout/stderr,
// e.message is just "Command failed: python ...".
function formatExecError(e: unknown): string {
  const err = e as { stdout?: string; stderr?: string; message?: string };
  const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
  return detail || (e instanceof Error ? e.message : String(e));
}

async function runPyScript(script: string, workspaceDir: string, tag: string): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  const scriptPath = path.join(workspaceDir, `_fileanalysis_${tag}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  await fs.writeFile(scriptPath, script, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`, PY_EXEC_OPTS);
    const lastLine = stdout.trim().split('\n').filter((l) => l.trim()).pop();
    if (!lastLine) return { ok: false, error: 'The script produced no output.' };
    try {
      return { ok: true, data: JSON.parse(lastLine) };
    } catch {
      return { ok: false, error: `Non-JSON output: ${lastLine.slice(0, 500)}` };
    }
  } catch (e) {
    return { ok: false, error: formatExecError(e) };
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}

function pyStr(s: string): string {
  return `r'''${s.replace(/'''/g, "' ''")}'''`;
}

function pyOptStr(s: string | undefined): string {
  return s === undefined ? 'None' : pyStr(s);
}

function resolveInputPath(rawPath: string, workspaceDir: string): string {
  return path.isAbsolute(rawPath) ? rawPath : path.join(workspaceDir, rawPath);
}

// Shared loader covering every format planned for Tier 1 (zero new
// dependency: CSV/TSV/text, JSON, Excel .xlsx/.xlsm via openpyxl already
// used by the Office agent, SQLite via the stdlib, SAS/Stata via pandas'
// own built-in readers, HTML tables via bs4/lxml already used by the SEO
// agent) and Tier 2 (small pure-Python packages installed for this agent:
// xlrd for legacy .xls, pyxlsb for .xlsb, odfpy for .ods/.odt). Parquet/
// Feather (Tier 3, needs pyarrow, ~30-50MB on Windows) is deliberately NOT
// included -- same size-vs-value tradeoff as Semgrep this session, left out
// unless a real need for it shows up.
const PY_LOADER_HELPER = `
import json, os, sqlite3
import pandas as pd

def _read_delimited(path):
    encodings = ['utf-8', 'utf-8-sig', 'latin-1']
    last_err = None
    for enc in encodings:
        try:
            return pd.read_csv(path, sep=None, engine='python', encoding=enc)
        except Exception as e:
            last_err = e
    raise last_err

def list_containers(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in ('.xlsx', '.xlsm', '.xls', '.xlsb', '.ods', '.odt'):
        xl = pd.ExcelFile(path)
        return {'kind': 'sheet', 'names': [str(n) for n in xl.sheet_names]}
    if ext in ('.db', '.sqlite', '.sqlite3'):
        con = sqlite3.connect(path)
        try:
            names = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        finally:
            con.close()
        return {'kind': 'table', 'names': names}
    if ext in ('.html', '.htm'):
        tables = pd.read_html(path)
        return {'kind': 'html table index', 'names': [f'{i} ({len(t)} rows x {len(t.columns)} cols)' for i, t in enumerate(tables)]}
    return {'kind': 'none', 'names': []}

def load_dataframe(path, sheet=None):
    ext = os.path.splitext(path)[1].lower()
    if ext in ('.csv', '.tsv', '.txt'):
        return _read_delimited(path)
    if ext == '.json':
        try:
            return pd.read_json(path)
        except ValueError:
            with open(path, 'r', encoding='utf-8') as f:
                data = json.load(f)
            return pd.json_normalize(data)
    if ext in ('.xlsx', '.xlsm'):
        return pd.read_excel(path, sheet_name=sheet if sheet is not None else 0, engine='openpyxl')
    if ext == '.xls':
        return pd.read_excel(path, sheet_name=sheet if sheet is not None else 0, engine='xlrd')
    if ext == '.xlsb':
        return pd.read_excel(path, sheet_name=sheet if sheet is not None else 0, engine='pyxlsb')
    if ext in ('.ods', '.odt'):
        return pd.read_excel(path, sheet_name=sheet if sheet is not None else 0, engine='odf')
    if ext in ('.db', '.sqlite', '.sqlite3'):
        con = sqlite3.connect(path)
        try:
            table = sheet
            if not table:
                tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]
                if not tables:
                    raise ValueError('No tables found in this SQLite database.')
                table = tables[0]
            return pd.read_sql_query(f'SELECT * FROM "{table}"', con)
        finally:
            con.close()
    if ext == '.dta':
        return pd.read_stata(path)
    if ext in ('.sas7bdat', '.xpt'):
        return pd.read_sas(path)
    if ext == '.xml':
        return pd.read_xml(path)
    if ext in ('.html', '.htm'):
        tables = pd.read_html(path)
        idx = int(sheet) if sheet is not None and str(sheet).lstrip('-').isdigit() else 0
        if idx >= len(tables) or idx < 0:
            raise ValueError(f'Only {len(tables)} table(s) found in this HTML file, index {idx} is out of range.')
        return tables[idx]
    raise ValueError(f'Unsupported file extension: "{ext}". Supported: .csv/.tsv/.txt, .json, .xlsx/.xlsm/.xls/.xlsb, .ods/.odt, .db/.sqlite/.sqlite3, .dta (Stata), .sas7bdat/.xpt (SAS), .xml, .html/.htm.')

def _json_safe(v):
    if pd.isna(v):
        return None
    if isinstance(v, (int, float)):
        return round(float(v), 4) if isinstance(v, float) else v
    return str(v)
`;

async function toolListFileSheets(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) return 'Refused: path is empty.';
  const filePath = resolveInputPath(rawPath, workspaceDir);
  if (!fsSync.existsSync(filePath)) return `Error: file not found -- ${filePath}`;
  const script = `${PY_LOADER_HELPER}
import json
try:
    info = list_containers(${pyStr(filePath)})
    print(json.dumps({"success": True, **info}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runPyScript(script, workspaceDir, 'sheets');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: ${res.data.error}`;
  const { kind, names } = res.data as { kind: string; names: string[] };
  if (kind === 'none') return 'This file has a single table -- no sheet/table name needed, call analyze_file directly.';
  if (names.length === 0) return `No ${kind}s found in this file.`;
  return `Found ${names.length} ${kind}(s):\n${names.map((n) => `- ${n}`).join('\n')}`;
}

interface ColumnInfo {
  name: string;
  dtype: string;
  missing: number;
  stats?: Record<string, number | null>;
  outliers_iqr?: number;
  top_values?: Record<string, number>;
}

async function toolAnalyzeFile(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) return 'Refused: path is empty.';
  const sheet = typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined;
  const filePath = resolveInputPath(rawPath, workspaceDir);
  if (!fsSync.existsSync(filePath)) return `Error: file not found -- ${filePath}`;
  const script = `${PY_LOADER_HELPER}
import json

try:
    df = load_dataframe(${pyStr(filePath)}, ${pyOptStr(sheet)})
    columns = []
    for col in df.columns:
        s = df[col]
        entry = {"name": str(col), "dtype": str(s.dtype), "missing": int(s.isna().sum())}
        if pd.api.types.is_numeric_dtype(s):
            desc = s.describe()
            entry["stats"] = {k: _json_safe(v) for k, v in desc.items()}
            q1, q3 = s.quantile(0.25), s.quantile(0.75)
            iqr = q3 - q1
            if iqr and iqr > 0:
                lower, upper = q1 - 1.5 * iqr, q3 + 1.5 * iqr
                entry["outliers_iqr"] = int(((s < lower) | (s > upper)).sum())
        else:
            top = s.value_counts().head(5)
            entry["top_values"] = {str(k): int(v) for k, v in top.items()}
        columns.append(entry)
    sample = json.loads(df.head(5).to_json(orient="records", date_format="iso"))
    print(json.dumps({"success": True, "rows": len(df), "cols": len(df.columns), "columns": columns, "sample_rows": sample}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runPyScript(script, workspaceDir, 'analyze');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: ${res.data.error}`;
  const d = res.data as { rows: number; cols: number; columns: ColumnInfo[]; sample_rows: Record<string, unknown>[] };
  const lines = [`Analyse de ${path.basename(filePath)}${sheet ? ` (${sheet})` : ''} -- ${d.rows} lignes x ${d.cols} colonnes.`, '', 'Colonnes :'];
  for (const c of d.columns) {
    if (c.stats) {
      const s = c.stats;
      const outlierNote = c.outliers_iqr ? `, ${c.outliers_iqr} valeur(s) aberrante(s) détectée(s) (IQR)` : '';
      lines.push(`- ${c.name} (${c.dtype}) : moyenne ${s.mean ?? '?'}, min ${s.min ?? '?'}, max ${s.max ?? '?'}, ${c.missing} valeur(s) manquante(s)${outlierNote}.`);
    } else if (c.top_values) {
      const top = Object.entries(c.top_values).map(([k, v]) => `"${k}" (${v})`).join(', ');
      lines.push(`- ${c.name} (${c.dtype}) : ${c.missing} valeur(s) manquante(s), valeurs les plus fréquentes -- ${top || 'aucune'}.`);
    } else {
      lines.push(`- ${c.name} (${c.dtype}) : ${c.missing} valeur(s) manquante(s).`);
    }
  }
  lines.push('', `Aperçu (${d.sample_rows.length} première(s) ligne(s)) :`, JSON.stringify(d.sample_rows, null, 2));
  return lines.join('\n');
}

async function toolAggregateFileData(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  const groupBy = typeof args.group_by === 'string' ? args.group_by.trim() : '';
  const valueColumn = typeof args.value_column === 'string' ? args.value_column.trim() : '';
  const agg = typeof args.agg === 'string' ? args.agg.trim() : '';
  const sheet = typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined;
  if (!rawPath) return 'Refused: path is empty.';
  if (!groupBy) return 'Refused: group_by is empty.';
  if (!agg) return 'Refused: agg is empty.';
  if (agg !== 'count' && !valueColumn) return 'Refused: value_column is required unless agg is "count".';
  const filePath = resolveInputPath(rawPath, workspaceDir);
  if (!fsSync.existsSync(filePath)) return `Error: file not found -- ${filePath}`;
  const script = `${PY_LOADER_HELPER}
import json

try:
    df = load_dataframe(${pyStr(filePath)}, ${pyOptStr(sheet)})
    group_by = ${pyStr(groupBy)}
    value_column = ${pyOptStr(valueColumn || undefined)}
    agg = ${pyStr(agg)}
    valid = {"sum", "mean", "count", "min", "max", "median"}
    if agg not in valid:
        raise ValueError(f'Unsupported agg "{agg}", use one of {sorted(valid)}.')
    if group_by not in df.columns:
        raise ValueError(f'Column "{group_by}" not found. Available: {list(df.columns)}')
    if agg == "count":
        result = df.groupby(group_by).size()
    else:
        if value_column not in df.columns:
            raise ValueError(f'Column "{value_column}" not found. Available: {list(df.columns)}')
        result = df.groupby(group_by)[value_column].agg(agg)
    result = result.sort_values(ascending=False)
    print(json.dumps({"success": True, "result": {str(k): _json_safe(v) for k, v in result.items()}}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runPyScript(script, workspaceDir, 'aggregate');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: ${res.data.error}`;
  const result = res.data.result as Record<string, number | null>;
  const entries = Object.entries(result);
  if (entries.length === 0) return 'No rows matched -- the result is empty.';
  const label = agg === 'count' ? 'nombre de lignes' : `${agg}(${valueColumn})`;
  return [`${label} par "${groupBy}" (trié décroissant) :`, ...entries.map(([k, v]) => `- ${k} : ${v}`)].join('\n');
}

async function toolFilterFileData(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const sheet = typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined;
  const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 200) : 50;
  if (!rawPath) return 'Refused: path is empty.';
  if (!query) return 'Refused: query is empty.';
  const filePath = resolveInputPath(rawPath, workspaceDir);
  if (!fsSync.existsSync(filePath)) return `Error: file not found -- ${filePath}`;
  const script = `${PY_LOADER_HELPER}
import json

try:
    df = load_dataframe(${pyStr(filePath)}, ${pyOptStr(sheet)})
    try:
        result = df.query(${pyStr(query)})
    except Exception as qe:
        raise ValueError(f'Invalid filter expression -- {qe}. Use pandas query syntax, e.g. \\'amount > 100 and category == "food"\\'. Available columns: {list(df.columns)}')
    total = len(result)
    limited = result.head(${limit})
    rows = json.loads(limited.to_json(orient="records", date_format="iso"))
    print(json.dumps({"success": True, "total_matches": total, "shown": len(rows), "rows": rows}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runPyScript(script, workspaceDir, 'filter');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: ${res.data.error}`;
  const d = res.data as { total_matches: number; shown: number; rows: Record<string, unknown>[] };
  if (d.total_matches === 0) return 'No rows matched this filter.';
  const truncNote = d.shown < d.total_matches ? ` (${d.total_matches} au total, affichage limité à ${d.shown})` : '';
  return [`${d.total_matches} ligne(s) trouvée(s)${truncNote} :`, JSON.stringify(d.rows, null, 2)].join('\n');
}

export async function runFileAnalysisAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'list_file_sheets':
        return await toolListFileSheets(args, workspaceDir);
      case 'analyze_file':
        return await toolAnalyzeFile(args, workspaceDir);
      case 'aggregate_file_data':
        return await toolAggregateFileData(args, workspaceDir);
      case 'filter_file_data':
        return await toolFilterFileData(args, workspaceDir);
      default:
        return `Refused: unknown file-analysis tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
