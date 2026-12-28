# One-time generator for the 3 PowerPoint theme templates used by
# create_powerpoint (see office/tools.ts). Run manually whenever a theme's
# design needs to change:
#   python build_powerpoint_templates.py
# python-pptx has no high-level API for a deck's theme (color scheme / font
# scheme) -- these live in a generic OPC part (theme1.xml) python-pptx never
# parses into objects, only raw bytes. Edited here via lxml directly, the
# same class of technique this app's own Word engine already uses for
# per-cell shading (no official API either).
import os
from lxml import etree
from pptx import Presentation
from pptx.util import Emu
from pptx.opc.constants import RELATIONSHIP_TYPE as RT

OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'templates', 'powerpoint')
os.makedirs(OUT_DIR, exist_ok=True)

NSMAP = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}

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
        'heading_font': 'Calibri',
        'body_font': 'Calibri',
    },
    'modern': {
        'dk2': '2563EB',
        'accent1': '2563EB',
        'accent2': '1D4ED8',
        'accent3': '1E3A8A',
        'accent4': '475569',
        'accent5': '0F172A',
        'accent6': '60A5FA',
        'heading_font': 'Segoe UI',
        'body_font': 'Segoe UI',
    },
    'bold': {
        'dk2': '111827',
        'accent1': '111827',
        'accent2': '2563EB',
        'accent3': '1E3A8A',
        'accent4': '475569',
        'accent5': '0F172A',
        'accent6': '60A5FA',
        'heading_font': 'Georgia',
        'body_font': 'Calibri',
    },
}


def set_solid_color(el, hex_color):
    # Replace whatever color child (a:srgbClr or a:sysClr) an a:dk2/accentN
    # element has with a plain a:srgbClr set to hex_color.
    for child in list(el):
        el.remove(child)
    srgb = etree.SubElement(el, '{http://schemas.openxmlformats.org/drawingml/2006/main}srgbClr')
    srgb.set('val', hex_color)


def build(theme_name, theme):
    prs = Presentation()
    # Real-world widescreen default -- see create_powerpoint's own doc
    # comment on why blank Presentation()'s 4:3 default is wrong today.
    prs.slide_width = Emu(12192000)
    prs.slide_height = Emu(6858000)

    master = prs.slide_masters[0]
    theme_part = master.part.part_related_by(RT.THEME)
    root = etree.fromstring(theme_part.blob)

    clr_scheme = root.find('.//a:clrScheme', NSMAP)
    set_solid_color(clr_scheme.find('a:dk2', NSMAP), theme['dk2'])
    set_solid_color(clr_scheme.find('a:accent1', NSMAP), theme['accent1'])
    set_solid_color(clr_scheme.find('a:accent2', NSMAP), theme['accent2'])
    set_solid_color(clr_scheme.find('a:accent3', NSMAP), theme['accent3'])
    set_solid_color(clr_scheme.find('a:accent4', NSMAP), theme['accent4'])
    set_solid_color(clr_scheme.find('a:accent5', NSMAP), theme['accent5'])
    set_solid_color(clr_scheme.find('a:accent6', NSMAP), theme['accent6'])

    font_scheme = root.find('.//a:fontScheme', NSMAP)
    major_latin = font_scheme.find('a:majorFont/a:latin', NSMAP)
    minor_latin = font_scheme.find('a:minorFont/a:latin', NSMAP)
    major_latin.set('typeface', theme['heading_font'])
    minor_latin.set('typeface', theme['body_font'])

    theme_part._blob = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)

    out_path = os.path.join(OUT_DIR, f'{theme_name}.pptx')
    prs.save(out_path)
    print(f'Wrote {out_path}')


if __name__ == '__main__':
    for name, theme in THEMES.items():
        build(name, theme)
