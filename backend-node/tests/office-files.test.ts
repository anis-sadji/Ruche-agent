import AdmZip from 'adm-zip';
import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Real files made by the real Python scripts, with names and texts that used
// to break them or run as code.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ruche-office-tests-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;

/* eslint-disable @typescript-eslint/no-require-imports */
const { runOfficeAppTool } = require('../agent/subagents/office/tools');
const { runFileAnalysisAppTool } = require('../agent/subagents/file-analysis/tools');
const { checkpointExistingFile, runTool } = require('../agent/tools');
const { db } = require('../db');

const dir = path.join(tmpHome, "Chiffre d'affaires d'été");
fs.mkdirSync(dir);
const trap = path.join(tmpHome, 'PWNED');
const inject = `x'''+str(open(r'${trap}','w').write('1'))+'''`;
const inject1 = `x' + str(open(r'${trap}','w').write('1')) + '`;
const at = (name: string) => path.join(dir, name);
const office = (name: string, file: string, args = {}): Promise<string> => runOfficeAppTool(name, { path: at(file), ...args }, tmpHome);
const py = (code: string, file: string) =>
  execFileSync('python', ['-c', `import sys\nsys.stdout.reconfigure(encoding='utf-8')\n${code}`, at(file)], { encoding: 'utf8' }).trim();
const fine = (result: string) => assert.doesNotMatch(result, /^Error|Refused|Traceback|SyntaxError|Cannot |No automatic undo/i, result);

const cells = [['A1', 'Mois'], ['B1', "Chiffre d'affaires"], ['A2', 'Jan'], ['B2', '10'], ['A3', "Fév '24"], ['B3', '30'], ['B4', '=SUM(B2:B3)']]
  .map(([address, value]) => ({ address, value }));

// Each evaluation takes about 20 seconds, hence one function per case.
const evaluate = async (file: string, sheet: string, asked: string, expected: RegExp): Promise<void> => {
  fine(await office('write_excel', file, { sheet, cells }));
  assert.match(await office('evaluate_excel_formulas', file, { sheet, cells: [asked] }), expected);
};
const formulas = () => evaluate("Totaux d'été.xlsx", 'Été', 'B4', /Été!B4 =SUM\(B2:B3\) = 40/);
// The formulas library does not support an apostrophe in a sheet name.
const formulasApostrophe = () => evaluate('Apostrophe.xlsx', "Ventes d'été", 'B4', /Ventes d'été!B4 .*contains an apostrophe/);
const formulasTrap = () => evaluate('Piège.xlsx', 'Été', inject1, /No formula cells found/);

async function excel(): Promise<void> {
  const file = "L'année.xlsx";
  const sheet = "Ventes d'été";
  fine(await office('write_excel', file, { sheet, cells }));
  fine(await office('add_excel_chart', file, { sheet, chartType: 'bar', title: "Chiffre d'affaires", dataRange: 'A1:B3' }));
  fine(await office('format_excel', file, { sheet, range: 'A1:B1', bold: true }));
  fine(await office('add_excel_conditional_formatting', file, { sheet, range: 'B2:B3', ruleType: 'colorScale' }));
  assert.match(await office('read_excel', file, { sheet }), /Chiffre d'affaires/);
  // The values that used to run as code.
  await office('read_excel', file, { sheet: inject1 });
  await office('format_excel', file, { sheet, range: inject1, bold: true });
  await office('add_excel_chart', file, { sheet: inject1, chartType: inject1, title: inject1, dataRange: inject1 });
  await office('add_excel_conditional_formatting', file, { sheet: inject1, range: inject1, ruleType: inject1 });
  assert.match(py("import openpyxl\nw=openpyxl.load_workbook(sys.argv[1])\ns=w[\"Ventes d'été\"]\nprint(s['B1'].value, len(s._charts))", file), /^Chiffre d'affaires \d/);
  fine(await office('rename_excel_sheet', file, { sheet, newName: "L'hiver" }));

  const analyse = (name: string, args = {}): Promise<string> => runFileAnalysisAppTool(name, { path: at(file), ...args }, tmpHome);
  assert.match(await analyse('list_file_sheets'), /L'hiver/);
  assert.match(await analyse('filter_file_data', { sheet: "L'hiver", query: '`Chiffre d\'affaires` == 30' }), /Fév '24/);
  assert.match(await analyse('filter_file_data', { query: `@__import__('os').system('echo 1 > "${trap}"')` }), /^Refused/);
}

async function word(): Promise<void> {
  const file = "Lettre d'Aïcha.docx";
  fine(await office('create_word_document', file, { title: "L'été '''", sections: [{ type: 'paragraph', text: `C'est "ça" ${inject}` }] }));
  fine(await office('append_word_document', file, { sections: [{ type: 'paragraph', text: "Fin d'année" }] }));
  fine(await office('edit_word_document', file, { find: "Fin d'année", replace: "Début d'année" }));
  fine(await office('format_word', file, { paragraphIndex: 0, bold: true, fontColor: '#FF0000' }));
  await office('format_word', file, { paragraphIndex: 0, fontColor: inject1 });
  assert.match(await office('read_document_text', file), /Début d'année/);
}

// The second backup of a file used to fail: the first one is hidden, and
// Windows refuses to copy onto a hidden file.
async function undo(): Promise<void> {
  const file = at('Notes.txt');
  for (const text of ['one', 'two', 'three']) {
    fs.writeFileSync(file, text);
    const { backupPath } = await checkpointExistingFile(file);
    assert.ok(backupPath);
    assert.strictEqual(fs.readFileSync(backupPath, 'utf8'), text);
    await new Promise((resolve) => setTimeout(resolve, 4100));
  }
  assert.ok(!fs.existsSync(`${file}.bak.tmp`));
}

async function archive(): Promise<void> {
  const zip = new AdmZip();
  zip.addFile('a.txt', Buffer.from('zero'));
  zip.writeZip(at('Archive.zip'));
  for (const content of ['one', 'two']) {
    const result = await runTool('write_file', { path: `${at('Archive.zip')}::a.txt`, content }, tmpHome);
    assert.doesNotMatch(String(result), /EPERM|^Error/);
    assert.strictEqual(new AdmZip(at('Archive.zip')).readAsText('a.txt'), content);
  }
}

async function pdf(): Promise<void> {
  const file = "Reçu d'août.pdf";
  execFileSync('python', ['-c', 'import sys\nfrom reportlab.pdfgen import canvas\nc=canvas.Canvas(sys.argv[1]);c.drawString(50,500,"Base");c.save()', at(file)]);
  fine(await office('add_pdf_overlay', file, { text: inject, pageIndex: 0 }));
  fine(await office('add_pdf_overlay', file, { text: "PAYÉ d'avance", pageIndex: 0 }));
  assert.match(py('import pypdf\nprint(pypdf.PdfReader(sys.argv[1]).pages[0].extract_text())', file), /PAYÉ d'avance/);
}

(async () => {
  let failed = 0;
  await Promise.all(
    [excel, formulas, formulasApostrophe, formulasTrap, word, pdf, undo, archive].map(async (run) => {
      try {
        await run();
        console.log(`PASS: ${run.name}`);
      } catch (error) {
        failed++;
        console.error(`FAIL: ${run.name}\n`, error);
      }
    })
  );
  if (fs.existsSync(trap)) {
    failed++;
    console.error('FAIL: a value was run as code');
  }
  db.close();
  fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `\n${failed} FAILED` : '\nALL OFFICE FILE TESTS PASSED');
  process.exit(failed ? 1 : 0);
})();
