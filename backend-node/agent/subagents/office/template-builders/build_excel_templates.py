# One-time generator for the 3 Excel theme templates used by write_excel
# (see office/tools.ts) when it creates a BRAND-NEW workbook. Run manually
# whenever a theme's design needs to change:
#   python build_excel_templates.py
#
# Confirmed live 2026-08-18 (previous version of this comment was wrong):
# openpyxl's built-in "Normal" named style silently has no effect on new
# cells (still true, still worth avoiding), BUT the workbook DOES carry a
# real, editable theme1.xml part (wb.loaded_theme, populated after a
# save+reload -- empty on a brand-new in-memory Workbook()) with the same
# <a:clrScheme>/<a:fontScheme> structure as PowerPoint's theme, editable
# the same way (raw XML via lxml, no high-level API). Setting accent1..6
# here means Excel's own BUILT-IN table styles (TableStyleMedium2 etc,
# which render banded rows using Accent1) automatically pick up this app's
# brand color -- write_excel now adds a real openpyxl Table object over
# clean tabular writes instead of manually painting every header/zebra
# cell by hand, the same "let the file's own native mechanism do the
# styling" shift Word/PowerPoint already went through.
import os
import openpyxl
from lxml import etree

OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'templates', 'excel')
os.makedirs(OUT_DIR, exist_ok=True)

NSMAP = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
A_NS = '{http://schemas.openxmlformats.org/drawingml/2006/main}'

# Explicit user rule 2026-08-18 ("n'utilise pas trop de couleurs que du
# bleu pro, noir") -- see the matching comment on DOCUMENT_THEME_PALETTES
# (office/tools.ts): blue/near-black/slate only, in every theme.
THEMES = {
    'corporate': {
        'dk2': '1F3864',
        'accent1': '1F3864',
        'accent2': '1F4E79',
        'accent3': '2C5282',
        'accent4': '475569',
        'accent5': '1E3A8A',
        'accent6': '64748B',
        'font': 'Calibri',
    },
    'modern': {
        'dk2': '2563EB',
        'accent1': '2563EB',
        'accent2': '1D4ED8',
        'accent3': '1E3A8A',
        'accent4': '475569',
        'accent5': '0F172A',
        'accent6': '60A5FA',
        'font': 'Segoe UI',
    },
    'bold': {
        'dk2': '111827',
        'accent1': '111827',
        'accent2': '2563EB',
        'accent3': '1E3A8A',
        'accent4': '475569',
        'accent5': '0F172A',
        'accent6': '60A5FA',
        'font': 'Calibri',
    },
}


def set_solid_color(el, hex_color):
    for child in list(el):
        el.remove(child)
    srgb = etree.SubElement(el, f'{A_NS}srgbClr')
    srgb.set('val', hex_color)


def build(theme_name, theme):
    wb = openpyxl.Workbook()
    sheet = wb.active
    sheet.sheet_view.showGridLines = False
    for col in 'ABCDEFGHIJ':
        sheet.column_dimensions[col].width = 16
    sheet.row_dimensions[1].height = 20

    # wb.loaded_theme is only populated after a real save+reload -- a
    # brand-new in-memory Workbook() has none yet to edit.
    tmp_path = os.path.join(OUT_DIR, f'_{theme_name}_tmp.xlsx')
    wb.save(tmp_path)
    wb2 = openpyxl.load_workbook(tmp_path)

    root = etree.fromstring(wb2.loaded_theme)
    clr_scheme = root.find('.//a:clrScheme', NSMAP)
    set_solid_color(clr_scheme.find('a:dk2', NSMAP), theme['dk2'])
    set_solid_color(clr_scheme.find('a:accent1', NSMAP), theme['accent1'])
    set_solid_color(clr_scheme.find('a:accent2', NSMAP), theme['accent2'])
    set_solid_color(clr_scheme.find('a:accent3', NSMAP), theme['accent3'])
    set_solid_color(clr_scheme.find('a:accent4', NSMAP), theme['accent4'])
    set_solid_color(clr_scheme.find('a:accent5', NSMAP), theme['accent5'])
    set_solid_color(clr_scheme.find('a:accent6', NSMAP), theme['accent6'])

    font_scheme = root.find('.//a:fontScheme', NSMAP)
    font_scheme.find('a:majorFont/a:latin', NSMAP).set('typeface', theme['font'])
    font_scheme.find('a:minorFont/a:latin', NSMAP).set('typeface', theme['font'])

    wb2.loaded_theme = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)

    out_path = os.path.join(OUT_DIR, f'{theme_name}.xlsx')
    wb2.save(out_path)
    os.remove(tmp_path)
    print(f'Wrote {out_path}')


if __name__ == '__main__':
    for name, theme in THEMES.items():
        build(name, theme)
