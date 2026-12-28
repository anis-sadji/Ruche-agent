# One-time generator for the 3 Word theme templates used by
# create_word_document (see office/tools.ts). Run manually whenever a
# theme's design needs to change:
#   python build_word_templates.py
# Each run OVERWRITES the .docx files in ../templates/word/ -- they are
# real, versioned template files, not something rebuilt on every request.
import os
import shutil
import zipfile
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from lxml import etree

OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'templates', 'word')
os.makedirs(OUT_DIR, exist_ok=True)

A_NSMAP = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}
A_NS = '{http://schemas.openxmlformats.org/drawingml/2006/main}'

# Explicit user rule 2026-08-18 ("n'utilise pas trop de couleurs que du
# bleu pro, noir"): every theme now draws only from shades of blue,
# near-black, and neutral slate/gray -- no amber, purple, red, pink, or
# teal-as-a-distinct-hue (modern's old primary, 0F766E, read as "another
# color" next to true blue and was dropped too). The 3 themes differ by
# which shade of blue/black dominates and by typography, not by hue
# family -- see the matching comment on DOCUMENT_THEME_PALETTES
# (office/tools.ts), the shared source of truth this mirrors.
THEMES = {
    'corporate': {
        'heading_font': 'Calibri',
        'body_font': 'Calibri',
        'primary': 'FFFFFF',       # title text on the banner
        'accent': '1F3864',        # dark navy -- banner fill, Heading 1
        # Real user report ("la couleur bleue est trop claire seulement",
        # the one remaining Word complaint after every other format's own
        # issues were fixed): this was 2E75B6 (RGB 46,117,182), a bright
        # medium blue -- fine as a small accent but too pale to look "pro"
        # when it's the color of every Heading 2/3 in the document.
        # Darkened to 1F4E79 (RGB 31,78,121, the stock Office "Accent,
        # Darker 25%" shade), still visibly distinct from the near-black
        # primary accent1 but reads as a deliberate deep blue, not a pale
        # one. Mirrored in build_excel_templates.py/build_powerpoint_
        # templates.py's own accent2 and in DOCUMENT_THEME_PALETTES
        # (office/tools.ts) -- same reasoning as every other cross-file
        # color mirror in this codebase (see set_docx_theme_colors above).
        'accent2': '1F4E79',       # deep blue -- Heading 2/3
        'eyebrow_color': 'A8C1E4', # light blue -- banner "RAPPORT" kicker (same as the PDF cover's own eyebrow)
        'body_color': '1A1A1A',
        'footer_text': 'Document généré automatiquement',
        'theme_accents': ['1F3864', '1F4E79', '2C5282', '475569', '1E3A8A', '64748B'],
    },
    'modern': {
        'heading_font': 'Segoe UI',
        'body_font': 'Segoe UI',
        'primary': 'FFFFFF',
        'accent': '2563EB',        # vivid blue
        'accent2': '1D4ED8',       # deep blue (was sky blue 0EA5E9 -- too pale, see office/tools.ts's DOCUMENT_THEME_PALETTES)
        'eyebrow_color': 'BFDBFE', # light blue -- same as the PDF cover's own eyebrow
        'body_color': '27272A',
        'footer_text': 'Document généré automatiquement',
        'theme_accents': ['2563EB', '1D4ED8', '1E3A8A', '475569', '0F172A', '60A5FA'],
    },
    'bold': {
        'heading_font': 'Georgia',
        'body_font': 'Calibri',
        'primary': 'FFFFFF',
        'accent': '111827',        # near-black banner
        'accent2': '2563EB',       # vivid blue
        'eyebrow_color': '93C5FD', # light blue -- same as the PDF cover's own eyebrow
        'body_color': '18181B',
        'footer_text': 'Document généré automatiquement',
        'theme_accents': ['111827', '2563EB', '1E3A8A', '475569', '0F172A', '60A5FA'],
    },
}


# Bug found live 2026-08-18 (real user report: "les couleurs c'est
# n'importe quoi" opening a generated Word doc): style_run_font below sets
# each named style's font.color.rgb directly, which IS the color Word
# shows for that style's own text -- but it does NOT touch the document's
# own embedded word/theme/theme1.xml, which still ships python-docx's
# stock Office theme (accent1 4F81BD blue, accent2 C0504D red-orange...).
# Anything in the file that resolves to a THEME color rather than a direct
# RGB (Word's own automatic/theme-aware chrome around styles, quick-style
# gallery previews, some inherited defaults) still pulled from that
# mismatched stock palette -- invisible in this app's own LibreOffice-
# based verification (LibreOffice was confirmed, separately, to under-
# render theme-driven styling in at least one other case -- Excel's native
# Table style -- so a real difference between LibreOffice and actual Word
# here is consistent with that, not a one-off surprise). Same fix already
# applied to the Excel/PowerPoint template builders: edit the real
# clrScheme XML directly (python-docx has no high-level API for this,
# same as openpyxl/python-pptx), so every theme-driven color in the file
# -- not just the styles this script sets explicitly -- agrees with the
# chosen brand palette.
def set_docx_theme_colors(docx_path, theme_hexes):
    tmp_path = docx_path + '.tmp'
    with zipfile.ZipFile(docx_path, 'r') as zin:
        theme_xml = zin.read('word/theme/theme1.xml')
        root = etree.fromstring(theme_xml)
        clr_scheme = root.find('.//a:clrScheme', A_NSMAP)
        names = ['dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']
        values = [theme_hexes[0]] + theme_hexes  # dk2 mirrors accent1 (the primary brand color)
        for name, hexval in zip(names, values):
            el = clr_scheme.find(f'a:{name}', A_NSMAP)
            if el is None:
                continue
            for child in list(el):
                el.remove(child)
            srgb = etree.SubElement(el, f'{A_NS}srgbClr')
            srgb.set('val', hexval)
        new_theme_xml = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)

        with zipfile.ZipFile(tmp_path, 'w', zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = new_theme_xml if item.filename == 'word/theme/theme1.xml' else zin.read(item.filename)
                zout.writestr(item, data)
    shutil.move(tmp_path, docx_path)


def set_cell_fill(cell, hex_color):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_color)
    tcPr.append(shd)


def style_run_font(style, font_name, size_pt, color_hex, bold=True):
    style.font.name = font_name
    style.font.size = Pt(size_pt)
    style.font.bold = bold
    style.font.color.rgb = RGBColor.from_string(color_hex)
    # East-Asian font fallback -- without this, some viewers silently keep
    # the old default (Calibri Light) for a subset of glyphs even after
    # style.font.name is set, since Word stores the "ascii" and "eastAsia"
    # typeface slots separately in the style's rPr.
    rpr = style.element.get_or_add_rPr()
    rFonts = rpr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = OxmlElement('w:rFonts')
        rpr.append(rFonts)
    rFonts.set(qn('w:eastAsia'), font_name)


def build(theme_name, theme):
    doc = Document()

    section = doc.sections[0]
    section.top_margin = Cm(2)
    section.bottom_margin = Cm(2)
    section.left_margin = Cm(2.2)
    section.right_margin = Cm(2.2)

    normal = doc.styles['Normal']
    style_run_font(normal, theme['body_font'], 11, theme['body_color'], bold=False)
    normal.paragraph_format.space_after = Pt(8)
    normal.paragraph_format.line_spacing = 1.15

    h1 = doc.styles['Heading 1']
    style_run_font(h1, theme['heading_font'], 18, theme['accent'])
    h1.paragraph_format.space_before = Pt(18)
    h1.paragraph_format.space_after = Pt(8)

    h2 = doc.styles['Heading 2']
    style_run_font(h2, theme['heading_font'], 14, theme['accent2'])
    h2.paragraph_format.space_before = Pt(14)
    h2.paragraph_format.space_after = Pt(6)

    h3 = doc.styles['Heading 3']
    style_run_font(h3, theme['heading_font'], 12, theme['body_color'])
    h3.paragraph_format.space_before = Pt(10)
    h3.paragraph_format.space_after = Pt(4)

    bullet = doc.styles['List Bullet']
    style_run_font(bullet, theme['body_font'], 11, theme['body_color'], bold=False)
    bullet.paragraph_format.space_after = Pt(4)

    # Title banner -- a 1x1 table used purely as a full-width colored box
    # (a Word paragraph can't carry a background fill on its own; a table
    # cell can). Holds the two Jinja tags docxtpl fills at render time.
    # Real user feedback on the first version of this banner ("la barre du
    # titre sur word c'est infecte"): a plain colored rectangle with just
    # the title in it read as noticeably plainer than this app's own PDF
    # cover (same session, "presque parfait"), which has a small uppercase
    # "RAPPORT" kicker line above the title and much more generous padding.
    # Rebuilt to match that same visual language instead of inventing a
    # different one for Word.
    # Real user report, real screenshot ("la case du titre elle est flex
    # elle s'adapte a la taille"): autofit=True lets Word freely resize
    # this table based on its OWN content (the title text's length) --
    # confirmed as the actual cause, not just a one-off render glitch: a
    # short title and a long one do not reliably produce the same banner
    # width with autofit on. Fixed layout with an explicit width (the
    # page's real usable width, computed from the section's own margins
    # rather than a guessed constant) makes the banner exactly full-width
    # every time, regardless of title length.
    usable_width = section.page_width - section.left_margin - section.right_margin
    table = doc.add_table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.width = usable_width
    table.columns[0].width = usable_width
    cell = table.rows[0].cells[0]
    cell.width = usable_width
    set_cell_fill(cell, theme['accent'])
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = OxmlElement('w:tcMar')
    # 300/260 dxa (~0.21in/0.18in) -- a middle ground between the
    # original 260dxa flat (read as cramped) and a since-reverted
    # 500/440/400/400 (read as oversized/"pas pro" once combined with the
    # paragraph-spacing fix above -- the two problems compounded, fixing
    # only one of them was not enough).
    margins = {'top': '300', 'bottom': '280', 'left': '320', 'right': '320'}
    for side, width in margins.items():
        node = OxmlElement(f'w:{side}')
        node.set(qn('w:w'), width)
        node.set(qn('w:type'), 'dxa')
        tcMar.append(node)
    tcPr.append(tcMar)

    eyebrow_para = cell.paragraphs[0]
    eyebrow_para.alignment = WD_ALIGN_PARAGRAPH.LEFT
    # Real user feedback ("regarde la taille sur word !!! c'est pas pro"):
    # the FIRST fix for the banner ("infecte") over-corrected -- generous
    # tcMar padding alone wasn't the whole story, each of these 3
    # paragraphs was also silently inheriting Normal style's own
    # space_after (8pt, set above) with nothing here overriding it, so
    # the gaps between eyebrow/title/subtitle stacked an extra ~16-24pt
    # on top of the padding, on top of the already-large 26pt title font
    # -- the combination read as an oversized block, not a compact
    # banner. Explicit tight spacing here now, instead of inheriting.
    eyebrow_para.paragraph_format.space_after = Pt(2)
    eyebrow_run = eyebrow_para.add_run('RAPPORT')
    eyebrow_run.bold = True
    eyebrow_run.font.size = Pt(10)
    eyebrow_run.font.name = theme['body_font']
    eyebrow_run.font.color.rgb = RGBColor.from_string(theme['eyebrow_color'])
    # Letter-spacing (w:spacing, twentieths of a point) -- the one thing
    # python-docx's Font object has no direct property for; matches the
    # PDF cover eyebrow's own letter-spacing (~0.08-0.12em) instead of
    # Word's default tight tracking, which is what actually makes a small
    # uppercase label read as a deliberate "kicker" instead of a stray
    # word.
    eyebrow_rpr = eyebrow_run.font.element.get_or_add_rPr()
    eyebrow_spacing = OxmlElement('w:spacing')
    eyebrow_spacing.set(qn('w:val'), '20')
    eyebrow_rpr.append(eyebrow_spacing)

    title_para = cell.add_paragraph()
    title_para.alignment = WD_ALIGN_PARAGRAPH.LEFT
    title_para.paragraph_format.space_before = Pt(0)
    title_para.paragraph_format.space_after = Pt(2)
    title_run = title_para.add_run('{{ title }}')
    title_run.bold = True
    title_run.font.size = Pt(26)
    title_run.font.name = theme['heading_font']
    title_run.font.color.rgb = RGBColor.from_string(theme['primary'])

    # Deliberately a plain substitution, not docxtpl's paragraph-removal
    # tag ({%p if %}) -- that tag's exact syntax proved fragile across
    # docxtpl versions during testing (kept throwing a Jinja parse error no
    # matter how the if/endif pairing was written) and an always-present,
    # possibly-empty subtitle line is a minor cosmetic cost, not a real bug,
    # versus a template that fails to render at all. The Python fill script
    # passes an empty string when no subtitle was given.
    subtitle_para = cell.add_paragraph()
    subtitle_para.paragraph_format.space_before = Pt(0)
    subtitle_para.paragraph_format.space_after = Pt(0)
    subtitle_run = subtitle_para.add_run('{{ subtitle }}')
    subtitle_run.font.size = Pt(13)
    subtitle_run.font.name = theme['body_font']
    subtitle_run.font.color.rgb = RGBColor.from_string(theme['primary'])

    doc.add_paragraph('')

    # Body placeholder -- the {{p ... }} form (not plain {{ ... }}) tells
    # docxtpl to drop the wrapping <w:p> around this tag before splicing in
    # the substituted value's raw XML -- required whenever the value is a
    # Subdoc/RichText that already carries its own <w:p> elements (a plain
    # {{ body }} left the wrapping paragraph in place, so the subdoc's own
    # paragraphs ended up double-nested and silently dropped on save/reopen
    # -- confirmed live while testing this template). See
    # createWordDocument's Python script for what builds this subdoc, one
    # call per section (heading/paragraph/bullets/table/callout/stats).
    body_para = doc.add_paragraph('{{p body }}')

    # Explicit user request 2026-08-19: dropped the "Document généré
    # automatiquement" footer text entirely -- a real, finished-looking
    # document doesn't announce how it was made. section.footer already
    # exists with an empty paragraph by default, so simply not writing
    # anything into it is enough (no footer text shows at all).

    out_path = os.path.join(OUT_DIR, f'{theme_name}.docx')
    doc.save(out_path)
    set_docx_theme_colors(out_path, theme['theme_accents'])
    print(f'Wrote {out_path}')


if __name__ == '__main__':
    for name, theme in THEMES.items():
        build(name, theme)
