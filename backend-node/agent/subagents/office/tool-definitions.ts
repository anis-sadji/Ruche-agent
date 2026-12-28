export const OFFICE_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'read_excel',
      description:
        'Reads an Excel (.xlsx) file with its real structure -- sheet names, and each non-empty cell\'s address ' +
        'and value for one sheet (e.g. "B2=120", or "=SUM(A1:A2) (=340)" for a formula). More reliable than ' +
        'read_file for anything beyond a quick glance, since it understands real cell types (numbers, formulas, ' +
        'dates) instead of flattening everything to plain text. Use this before write_excel to see exact cell ' +
        'addresses to target.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string', description: 'Sheet name to read. Defaults to the first sheet if omitted.' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'evaluate_excel_formulas',
      description:
        "Computes and returns the REAL result of formula cells in an Excel file -- read_excel only shows a " +
        "formula's cached value if the file was already opened by a real spreadsheet app since the formula was " +
        "written; a formula just created by write_excel has no computed result yet. Use this right after writing " +
        "a formula to know its actual value (e.g. to report a total to the person, or to use it in a decision) " +
        "without needing Excel/LibreOffice to open the file first.",
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string', description: 'Sheet name. Defaults to every sheet if omitted.' },
          cells: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional specific cell addresses to evaluate, e.g. ["B2", "B3"]. Defaults to every formula cell found.'
          }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'preview_office_file',
      description:
        'Renders an EXISTING .docx/.xlsx/.pptx file to a PNG image so you (or the person) can see roughly what it ' +
        'looks like, without opening it in Word/Excel/PowerPoint. Only the first page/slide is rendered -- for a ' +
        "multi-page document this is a quick preview, not a full export. Requires LibreOffice to be installed on " +
        "this machine; if it isn't, this refuses with a clear message instead of guessing.",
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_excel',
      description:
        'Writes data (single value, 1D array, or 2D array) to an Excel file. If the file does not exist, it will be ' +
        'created from one of 3 real, professionally pre-designed templates (see the `style.theme` parameter). ' +
        'Formatting is automatic and context-aware: a brand-new sheet gets a presentable default (colored header ' +
        'row, zebra striping, columns auto-sized to fit their content) with no extra call needed. Modifying an ' +
        'EXISTING sheet leaves its current formatting untouched by default -- never resets a cell\'s style just ' +
        'because a new value was written into it (theme/title are only relevant when creating a brand-new file, ' +
        'ignored otherwise). If the user specifies a particular look (a color, bold, a number format, a column ' +
        'width...), set it explicitly via the style/column_widths parameters below -- that always wins over both ' +
        'defaults above.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string', description: 'Sheet name. Defaults to the first sheet (existing file) or "Sheet1" (new file) if omitted.' },
          range: { type: 'string', description: 'Cell or range address, e.g. "A1" or "A1:D1"' },
          title: {
            type: 'string',
            description:
              'Optional sheet title, shown in a colored banner row above your data -- only applied when this call ' +
              'CREATES a brand-new file/sheet (ignored when modifying an existing one). Your `cells` addresses ' +
              'stay exactly as you write them (e.g. still start your header at "A1") -- the banner is inserted ' +
              'above automatically, you do not need to leave row 1 empty yourself. Strongly recommended for any ' +
              'new spreadsheet -- a bare data grid with no title reads as unfinished.'
          },
          style: {
            type: 'object',
            description: 'Workbook-wide theme, only used when this call CREATES a brand-new file -- ignored when modifying an existing one.',
            properties: {
              theme: {
                type: 'string',
                enum: ['corporate', 'modern', 'bold'],
                description:
                  '"corporate" (navy, classic business, default when unset), "modern" (vivid blue), or "bold" ' +
                  '(near-black + blue, high-contrast). Same 3 named themes as create_word_document/' +
                  'create_powerpoint/create_pdf_document -- pick one consistently across a multi-file request ' +
                  'unless the user wants them to differ.'
              }
            }
          },
          cells: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                address: { type: 'string', description: 'Cell address, e.g. "B2".' },
                value: {
                  type: 'string',
                  description: 'Cell value as text -- numbers and formulas (starting with "=") are detected automatically.'
                },
                style: {
                  type: 'object',
                  description: 'Optional explicit formatting for this cell -- only needed when the user asked for a specific look; otherwise leave unset and let the automatic defaults/existing formatting apply.',
                  properties: {
                    bold: { type: 'boolean' },
                    italic: { type: 'boolean' },
                    fontColor: { type: 'string', description: 'Hex color, e.g. "FF0000" or "#FF0000".' },
                    backgroundColor: { type: 'string', description: 'Hex fill color, e.g. "FFFF00".' },
                    numberFormat: { type: 'string', description: 'Excel number format code, e.g. "0.00%", "#,##0.00", "dd/mm/yyyy".' },
                    align: { type: 'string', enum: ['left', 'center', 'right'] }
                  }
                }
              },
              required: ['address', 'value']
            }
          },
          column_widths: {
            type: 'object',
            description: 'Explicit column widths, e.g. {"A": 20, "B": 15} -- overrides auto-fit for the columns listed. Only set this when the user asked for specific widths.'
          },
          auto_fit_columns: {
            type: 'boolean',
            description: 'Force auto-fit column widths on or off. Defaults to on for a brand-new sheet and off when modifying an existing one -- only set this to override that default.'
          },
          kpis: {
            type: 'array',
            description:
              'Optional row of colored KPI tiles (big number + short label, e.g. {value:"1.2M€", label:"Chiffre ' +
              "d'affaires\"}) shown right below the title banner -- turns a plain data grid into an actual " +
              'dashboard. Only applied when this call CREATES a brand-new file/sheet (ignored when modifying an ' +
              'existing one). Card colors are theme-controlled (same rotation as create_word_document/' +
              'create_pdf_document/create_powerpoint\'s own stat cards) -- not settable per card. 3-5 KPIs reads ' +
              'best; use it for a dashboard-style sheet, skip it for a plain data table. Keep this simple and ' +
              'clean -- number + short label only, no icons here.',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string', description: 'The big number/figure, e.g. "1.2M€", "+18%", "342".' },
                label: { type: 'string', description: 'Short label under the value, e.g. "Chiffre d\'affaires".' }
              }
            }
          }
        },
        required: ['path', 'cells']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_word_document',
      description:
        'Generates a brand-new Word (.docx) document from structured content -- a title plus an ordered list of ' +
        'sections (headings, paragraphs, bullet lists, simple tables). Always fully regenerates the file, starting ' +
        'from one of 3 real, professionally pre-designed templates (a real Word theme with its own genuine ' +
        'heading/table styles, not built from a blank page) -- see the `style.theme` parameter. If the path ' +
        'already exists and the user wants to ADD to it rather than replace it, use append_word_document instead ' +
        '-- that one preserves the existing document\'s content and style; this one always overwrites everything ' +
        '(with an automatic undo checkpoint first -- undo_last_change reverts it). Only set per-section ' +
        'color/bold fields when the user actually asked for a specific look -- otherwise leave them unset and let ' +
        'the chosen theme\'s own presentable default apply.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          title: { type: 'string', description: 'Document title, shown in a colored banner at the top.' },
          subtitle: { type: 'string', description: 'Optional, shown under the title in the same banner.' },
          style: {
            type: 'object',
            description: 'Document-wide formatting -- only set when the user asked for it.',
            properties: {
              orientation: { type: 'string', enum: ['portrait', 'landscape'] },
              theme: {
                type: 'string',
                enum: ['corporate', 'modern', 'bold'],
                description:
                  '"corporate" (navy, classic business report, default when unset), "modern" (vivid blue, ' +
                  'minimal, generous whitespace), or "bold" (near-black + blue, high-contrast, pitch-style). Same ' +
                  '3 named themes across create_word_document/create_pdf_document/create_powerpoint/write_excel -- ' +
                  'pick one consistently across a multi-file request unless the user wants them to differ.'
              }
            }
          },
          sections: {
            type: 'array',
            description: 'Ordered list of content blocks making up the document body.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['heading', 'paragraph', 'bullets', 'table', 'callout', 'stats', 'image'] },
                level: { type: 'number', description: 'Heading level 1-3 (only for type "heading").' },
                text: { type: 'string', description: 'Text content (for type "heading", "paragraph", or "callout").' },
                items: {
                  type: 'array',
                  description:
                    'For type "bullets": array of bullet point strings. For type "stats": array of {value, label} ' +
                    'objects -- a few big bold "key figures" (e.g. value "3,2 M€" label "Budget") drawn as colored ' +
                    'cards side by side, same concept as create_powerpoint\'s stats field. Use for a metrics/KPI ' +
                    'moment instead of burying numbers in a paragraph. Card colors are theme-controlled, not ' +
                    'settable per card -- there is no color field here, by design (keeps every card on the same ' +
                    'brand palette instead of an arbitrary per-card color).'
                },
                rows: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                  description: 'Table rows, each an array of cell strings; the first row is treated as the header (only for type "table").'
                },
                color: { type: 'string', description: 'Hex text color for this heading/paragraph/bullets block -- only if the user asked for one.' },
                bold: { type: 'boolean', description: 'For type "heading" or "paragraph" only.' },
                italic: { type: 'boolean', description: 'For type "paragraph" only.' },
                headerColor: { type: 'string', description: 'Hex background color for the table\'s header row (type "table" only).' },
                backgroundColor: { type: 'string', description: 'Type "callout" only. Hex box background color -- default a light blue if unset.' },
                textColor: { type: 'string', description: 'Type "callout" only. Hex text color inside the box.' },
                path: {
                  type: 'string',
                  description:
                    'Type "image" only. Path to an existing local image file (e.g. a chart/infographic PNG the ' +
                    'Visuals agent already made) to embed here, centered. Only a real file that already exists -- ' +
                    'never invent a path, and never try to fetch an image from the web (not supported). Silently ' +
                    'skipped if the path doesn\'t exist.'
                },
                width: { type: 'number', description: 'Type "image" only. Display width in inches. Defaults to 5.5 (a sensible size on a normal page) if unset.' },
                caption: { type: 'string', description: 'Type "image" only. Optional short caption shown centered under the image.' }
              },
              required: ['type']
            }
          }
        },
        required: ['path', 'sections']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'append_word_document',
      description:
        'Adds content to the END of an EXISTING Word (.docx) document -- headings/paragraphs/bullets/tables use ' +
        'that SAME document\'s own existing styles automatically (whatever it already looks like), so its current ' +
        'content and formatting are never touched or reset. This is the right tool whenever the user wants to add ' +
        'to a Word document that already exists, as opposed to create_word_document, which always regenerates the ' +
        'whole file from scratch and would lose everything already in it. Fails clearly if the path doesn\'t exist ' +
        'yet -- use create_word_document first in that case. Saves an automatic undo checkpoint first -- ' +
        'undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sections: {
            type: 'array',
            description: 'Ordered list of content blocks to append after the document\'s existing content.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['heading', 'paragraph', 'bullets', 'table', 'callout', 'stats', 'image'] },
                level: { type: 'number', description: 'Heading level 1-3 (only for type "heading").' },
                text: { type: 'string', description: 'Text content (for type "heading", "paragraph", or "callout").' },
                items: {
                  type: 'array',
                  description:
                    'For type "bullets": array of bullet point strings. For type "stats": array of {value, label} ' +
                    'objects -- a few big bold "key figures" drawn as colored cards side by side, same concept as ' +
                    'create_powerpoint\'s stats field. Card colors are theme-controlled, not settable per card.'
                },
                rows: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                  description: 'Table rows, each an array of cell strings; the first row is treated as the header (only for type "table").'
                },
                color: { type: 'string', description: 'Hex text color -- only if the user asked for one; otherwise the document\'s existing style is used as-is.' },
                bold: { type: 'boolean', description: 'For type "heading" or "paragraph" only -- only if the user asked for it.' },
                italic: { type: 'boolean', description: 'For type "paragraph" only -- only if the user asked for it.' },
                backgroundColor: { type: 'string', description: 'Type "callout" only. Hex box background color -- default a light blue if unset.' },
                textColor: { type: 'string', description: 'Type "callout" only. Hex text color inside the box.' },
                path: {
                  type: 'string',
                  description:
                    'Type "image" only. Path to an existing local image file (e.g. a chart/infographic PNG the ' +
                    'Visuals agent already made) to embed here, centered. Only a real file that already exists -- ' +
                    'never invent a path, and never try to fetch an image from the web (not supported). Silently ' +
                    'skipped if the path doesn\'t exist.'
                },
                width: { type: 'number', description: 'Type "image" only. Display width in inches. Defaults to 5.5 (a sensible size on a normal page) if unset.' },
                caption: { type: 'string', description: 'Type "image" only. Optional short caption shown centered under the image.' }
              },
              required: ['type']
            }
          }
        },
        required: ['path', 'sections']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_word_document',
      description:
        'Replaces ONE specific existing passage in a Word (.docx) document with new text -- the right tool when ' +
        'the person wants to fix/change a specific part of a document that already exists (a typo, a wrong figure, ' +
        'one paragraph\'s wording), as opposed to append_word_document (adds new content at the END) or ' +
        'create_word_document (regenerates the ENTIRE file from scratch, losing everything else). `find` must ' +
        'match the EXISTING text EXACTLY (use read_document_text first to copy it verbatim if unsure) and must be ' +
        'unique in the document -- fails clearly (naming how many matches it found) if the text doesn\'t exist or ' +
        'appears more than once, rather than guessing which occurrence was meant. Saves an automatic undo ' +
        'checkpoint first -- undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          find: { type: 'string', description: 'The exact existing text to replace -- must match verbatim and be unique in the document.' },
          replace: { type: 'string', description: 'The new text to put in its place.' }
        },
        required: ['path', 'find', 'replace']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_pdf_document',
      description:
        'Generates a brand-new PDF from structured content -- the exact same {title, sections} shape as ' +
        'create_word_document (headings, paragraphs, bullet lists, simple tables), rendered through a real ' +
        'browser engine from one of 3 professionally pre-designed HTML/CSS templates (real flexbox layout, ' +
        'gradients, card-based stats, inline icons -- see the `style.theme` parameter). Use this when the user ' +
        'specifically wants a PDF rather than a Word document (e.g. something meant to be read-only or printed). ' +
        'Overwriting an existing path regenerates it fully and saves an automatic undo checkpoint first -- ' +
        'undo_last_change reverts it. Only set the color/bold/italic fields per section when the user actually ' +
        'asked for a specific look -- otherwise leave them unset and let the chosen theme\'s own presentable ' +
        'default apply.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          title: {
            type: 'string',
            description:
              'The REAL document title (e.g. "L\'Impact de l\'IA sur le Travail"), shown big and bold in the ' +
              'cover banner. A small "RAPPORT" eyebrow label already appears above it automatically -- never pass ' +
              'a generic placeholder here like "Rapport"/"Document"/"Présentation", and never repeat this same ' +
              'title again as the first heading in `sections` (the cover already shows it).'
          },
          subtitle: { type: 'string', description: 'Optional, shown under the title in the same cover banner.' },
          style: {
            type: 'object',
            description: 'Document-wide theme -- only set when the user asked for it.',
            properties: {
              theme: {
                type: 'string',
                enum: ['corporate', 'modern', 'bold'],
                description:
                  '"corporate" (navy, classic business report, default when unset), "modern" (vivid blue, ' +
                  'minimal), or "bold" (near-black + blue, serif headings, high-contrast). Same 3 named themes ' +
                  'as create_word_document/create_powerpoint/write_excel -- pick one consistently across a ' +
                  'multi-file request unless the user wants them to differ.'
              }
            }
          },
          sections: {
            type: 'array',
            description: 'Ordered list of content blocks making up the document body.',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['heading', 'paragraph', 'bullets', 'table', 'callout', 'stats', 'image'] },
                level: { type: 'number', description: 'Heading level 1-3 (only for type "heading").' },
                text: { type: 'string', description: 'Text content (for type "heading", "paragraph", or "callout").' },
                icon: {
                  type: 'string',
                  description:
                    'Optional icon shown next to the heading, or next to a callout (defaults to "info" if unset ' +
                    'for callout). Same icon set as create_infographic -- see that tool\'s description for the ' +
                    'exact allowed list. Only set on a heading when it genuinely fits a section (e.g. "trending-up" ' +
                    'for a growth section) -- most headings do not need one.'
                },
                items: {
                  type: 'array',
                  description:
                    'For type "bullets": array of bullet point strings. For type "stats": array of ' +
                    '{value, label, icon?} objects -- a few big bold "key figures" drawn as colored cards side by ' +
                    'side, same concept as create_powerpoint\'s stats field (same icon set too). Card colors are ' +
                    'theme-controlled, not settable per card -- there is no color field here, by design (keeps ' +
                    'every card on the same brand palette instead of an arbitrary per-card color).'
                },
                rows: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                  description: 'Table rows, each an array of cell strings; the first row is treated as the header (only for type "table").'
                },
                color: { type: 'string', description: 'Hex text color -- only if the user asked for one (heading/paragraph/bullets).' },
                bold: { type: 'boolean', description: 'Only set if the user asked for it (paragraph -- headings are bold by default).' },
                italic: { type: 'boolean', description: 'Only set if the user asked for it (paragraph only).' },
                headerColor: { type: 'string', description: 'Hex color for the table header row text -- only if the user asked for one (table only).' },
                backgroundColor: { type: 'string', description: 'Type "callout" only. Hex box background color -- default a themed tint if unset.' },
                textColor: { type: 'string', description: 'Type "callout" only. Hex text color inside the box.' },
                path: {
                  type: 'string',
                  description:
                    'Type "image" only. Path to an existing local image file (e.g. a chart/infographic PNG the ' +
                    'Visuals agent already made) to embed here, centered. Only a real file that already exists -- ' +
                    'never invent a path, and never try to fetch an image from the web (not supported). Silently ' +
                    'skipped if the path doesn\'t exist.'
                },
                width: { type: 'number', description: 'Type "image" only. Display width in inches. Defaults to 5.5 (a sensible size on a normal page) if unset.' },
                caption: { type: 'string', description: 'Type "image" only. Optional short caption shown centered under the image.' }
              },
              required: ['type']
            }
          }
        },
        required: ['path', 'sections']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_document_text',
      description:
        'Reads real text content from a PDF, .docx, or other Office document. Does NOT do OCR and cannot see ' +
        'images -- if the path is an image file, tell the user to attach it directly in the chat message instead ' +
        'so it\'s sent as a real picture.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_excel_chart',
      description:
        'Adds a chart (Bar, Line, or Pie) to an Excel (.xlsx) file headlessly without needing Excel to be open.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string' },
          chartType: { type: 'string', enum: ['bar', 'line', 'pie'] },
          title: { type: 'string' },
          dataRange: {
            type: 'string',
            description:
              'Range of cells for the chart, e.g. "A1:C5". The FIRST column of this range is always treated as ' +
              'the category labels (the x-axis, e.g. month names) -- every other column becomes a data series. ' +
              'Include the header row (column names become series/legend labels automatically).'
          },
          theme: {
            type: 'string',
            enum: ['corporate', 'modern', 'bold'],
            description:
              'Same 3 named themes as write_excel/create_word_document/create_powerpoint/create_pdf_document -- ' +
              'match whichever theme this workbook already uses. Defaults to "corporate" if unset, so pass this ' +
              'explicitly whenever the sheet was created with a different theme, or the chart\'s colors will not ' +
              'match the rest of the file.'
          }
        },
        required: ['path', 'sheet', 'chartType', 'dataRange']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_excel_conditional_formatting',
      description:
        'Adds a real Excel conditional formatting rule to a cell range (a genuine Excel feature -- the range ' +
        'stays live, it updates automatically as the underlying values change, not a one-time color snapshot). ' +
        'Three rule types: "colorScale" (a gradient from low to high values -- red-to-green by default, common for ' +
        '"heat map" style ranges), "dataBar" (an in-cell bar proportional to the value, common for quick visual ' +
        'comparison of a numeric column), "cellValue" (highlight cells matching a simple comparison, e.g. above a ' +
        'threshold). Only use when it genuinely helps read the data (a KPI/status column, a heat map of ' +
        'performance) -- not on every column by default.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string' },
          range: { type: 'string', description: 'Cell range the rule applies to, e.g. "B2:B20".' },
          ruleType: { type: 'string', enum: ['colorScale', 'dataBar', 'cellValue'] },
          options: {
            type: 'object',
            description: 'Fields depend on ruleType -- only set what applies to the chosen type.',
            properties: {
              minColor: { type: 'string', description: 'colorScale only. Hex color for the lowest value -- default a soft red.' },
              midColor: { type: 'string', description: 'colorScale only, optional. Hex color for the midpoint -- omit for a simple 2-color scale.' },
              maxColor: { type: 'string', description: 'colorScale only. Hex color for the highest value -- default a soft green.' },
              color: { type: 'string', description: 'dataBar only. Hex bar color -- default a soft blue.' },
              operator: { type: 'string', enum: ['greaterThan', 'lessThan', 'equal', 'between'], description: 'cellValue only.' },
              value: { type: 'string', description: 'cellValue only. The threshold (or the range\'s lower bound for "between").' },
              value2: { type: 'string', description: 'cellValue only, "between" operator only. The range\'s upper bound.' },
              fillColor: { type: 'string', description: 'cellValue only. Hex fill color for matching cells -- default a soft red.' }
            }
          }
        },
        required: ['path', 'range', 'ruleType']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_excel_macro',
      description:
        'Does NOT actually inject the macro into the Excel file -- there is no reliable way to compile/embed real ' +
        'VBA into a workbook headlessly (would need Excel itself or a VBA compiler, neither available here), and ' +
        'this app deliberately does not build that capability regardless (VBA macro injection into Office files is ' +
        'one of the most common malware delivery techniques, not appropriate for a general assistant to do freely). ' +
        'This instead writes the VBA source code to a plain-text sidecar file (.vba) next to the workbook, for the ' +
        'user to paste into the VBA editor (Alt+F11) themselves. Always tell the user this explicitly -- never ' +
        'describe this as "the macro has been added" or imply it will run.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          macroCode: { type: 'string', description: 'The VBA script to inject.' },
          moduleName: { type: 'string', description: 'The name of the VBA module (e.g. "Module1").' }
        },
        required: ['path', 'macroCode']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_excel_power_query',
      description:
        'Does NOT actually inject the query into the Excel file -- Power Query\'s storage format inside .xlsx ' +
        '(the compressed "DataMashup" binary part) is undocumented and reimplementing it from scratch is out of ' +
        'scope here. This instead writes the M code to a plain-text sidecar file (.m) next to the workbook, for the ' +
        'user to paste into Power Query Editor (Data > Get Data > Launch Power Query Editor > Advanced Editor) ' +
        'themselves. Always tell the user this explicitly -- never describe this as "the query has been added".',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          queryName: { type: 'string' },
          mCode: { type: 'string', description: 'The Power Query M code.' }
        },
        required: ['path', 'queryName', 'mCode']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_excel_sheet',
      description:
        'Deletes ONE specific sheet from an existing Excel workbook -- other sheets and their content are ' +
        'untouched. Fails clearly if the sheet name doesn\'t exist (naming the real sheets in the file), or if ' +
        'it\'s the only sheet left in the workbook (a workbook can\'t have zero sheets). Saves an automatic undo ' +
        'checkpoint first -- undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string', description: 'The exact name of the sheet to delete.' }
        },
        required: ['path', 'sheet']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_excel_sheet',
      description:
        'Renames ONE specific sheet in an existing Excel workbook -- its own content and any charts/tables on it ' +
        'are untouched, only the tab name changes. Also automatically finds and rewrites any formula on ANOTHER ' +
        'sheet that references this one by its OLD name (e.g. =OldName!A1 becomes =NewName!A1), whether the old ' +
        'name appears quoted or bare in the formula, so cross-sheet formulas keep working instead of breaking ' +
        '(#REF!) -- the returned message says how many formulas were updated and on how many sheets. Fails ' +
        'clearly if the current name doesn\'t exist, or if the new name is already used by another sheet. Saves ' +
        'an automatic undo checkpoint first -- undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string', description: 'The sheet\'s current exact name.' },
          newName: { type: 'string', description: 'The new name for this sheet (max 31 characters, cannot contain : \\\\ / ? * [ ]).' }
        },
        required: ['path', 'sheet', 'newName']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'format_excel',
      description:
        'Applies formatting (colors, bold, alignment) to a specific cell or range in an Excel file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          sheet: { type: 'string' },
          range: { type: 'string', description: 'Cell or range address, e.g. "A1" or "A1:D1"' },
          style: {
            type: 'object',
            properties: {
              bold: { type: 'boolean' },
              italic: { type: 'boolean' },
              fontColor: { type: 'string', description: 'Hex code, e.g. "FF0000"' },
              backgroundColor: { type: 'string', description: 'Hex code, e.g. "FFFF00"' },
              numberFormat: { type: 'string', description: 'Excel number format string, e.g. "0.00%"' }
            }
          }
        },
        required: ['path', 'range', 'style']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_powerpoint',
      description:
        'Creates a brand-new PowerPoint presentation (.pptx) with the given slides -- always fully regenerates the ' +
        'file, starting from one of 3 real, professionally pre-designed theme templates (a real PowerPoint theme -- ' +
        'color scheme and font pairing -- not python-pptx\'s generic blank deck). If the path already exists and ' +
        'the user wants to ADD slides to it rather than replace it, use append_powerpoint instead -- that one ' +
        'preserves the existing slides and theme; this one always overwrites everything (with an automatic undo ' +
        'checkpoint first -- undo_last_change reverts it). Only set the color/bold fields per slide when the user ' +
        'actually asked for a specific look -- otherwise leave them unset and let the chosen theme\'s own ' +
        'presentable default apply.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          style: {
            type: 'object',
            description: 'Deck-wide theme -- only set when the user asked for it.',
            properties: {
              theme: {
                type: 'string',
                enum: ['corporate', 'modern', 'bold'],
                description:
                  '"corporate" (navy, classic business, default when unset), "modern" (vivid blue, ' +
                  'minimal), or "bold" (near-black + blue, high-contrast). Same 3 named themes as ' +
                  'create_word_document/create_pdf_document/write_excel -- pick one consistently across a ' +
                  'multi-file request unless the user wants them to differ.'
              }
            }
          },
          slides: {
            type: 'array',
            description:
              'One entry per slide -- but do NOT default to one slide per sub-topic. A real screenshot showed a ' +
              '7-slide deck where 4 separate slides each carried only 2 cards/stats, leaving over half of every ' +
              'one of those slides visibly empty below the content -- exactly the kind of thin deck to avoid. ' +
              'Before adding a new slide for a sub-topic, check whether it would only produce 1-2 cards/stats/' +
              'short bullets: if so, merge it onto the previous or next related slide instead (a slide with 4 ' +
              'cards from two combined sub-topics reads as more complete than two slides with 2 cards each). ' +
              'Fewer, fuller slides beat more, sparser ones. ' +
              'SEPARATELY: `content` (prose/bullets), `cards`, `stats`, and `type: "table"` are four EQUALLY ' +
              'valid layouts, not a ranked preference -- a real 2-deck test showed every single content slide ' +
              'using cards or stats and NOT ONE using an actual bulleted list, even on a slide that was pure ' +
              'sequential prose better suited to bullets/a short paragraph. Pick per-slide based on what that ' +
              'slide\'s content actually is (a genuine numbered/ordered list or a short explanation -> `content` ' +
              'with bullets or prose; 2-4 parallel described things -> `cards`; 2-4 numbers/KPIs -> `stats`; row/' +
              'column data -> table) -- vary the choice slide to slide across a deck the way a real designer ' +
              'would, don\'t let one type (cards especially) dominate the whole deck by default. If the person ' +
              'explicitly asks for bullet points/a list ("des points", "bullet points", "une liste"), honor that ' +
              'literally with `content` bullets on that slide -- do not silently substitute cards instead.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                content: {
                  type: 'string',
                  description:
                    'Free-form body text for this slide -- a short intro/explanation paragraph, or several ' +
                    'bullet lines joined with \\n (NOT a JSON array -- this is a single string, unlike ' +
                    'create_word_document/create_pdf_document\'s "items" field for bullets). A fully first-class ' +
                    'layout choice on its own (not just a fallback or an intro for cards) -- the right pick ' +
                    'whenever the content genuinely IS a short explanation or a real list of points, especially ' +
                    'when the person explicitly asked for bullet points. Can also be combined with `cards`/`stats` ' +
                    'on the SAME slide -- e.g. a 1-2 sentence intro explaining the topic, then a `cards` row ' +
                    'breaking it into 2-4 points -- both render together, in that order.'
                },
                type: {
                  type: 'string',
                  enum: ['table'],
                  description:
                    'Set to "table" for a slide that shows a real data table (a comparison, a risk/mitigation ' +
                    'grid, a schedule, a pricing matrix -- anything genuinely row/column-shaped) instead of prose ' +
                    'or cards. When set, this slide renders ONLY the table -- do not also set content/stats/cards ' +
                    'on the same slide.'
                },
                rows: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                  description: 'Table rows, each an array of cell strings; the first row is treated as the header (only for type "table").'
                },
                headerColor: { type: 'string', description: 'Hex background color for the table\'s header row (type "table" only) -- defaults to this slide\'s own accent color when unset.' },
                icon: {
                  type: 'string',
                  description:
                    'Optional icon shown in a small colored badge next to this slide\'s title. Same icon set as ' +
                    'create_infographic -- see that tool\'s description for the exact allowed list. Left unset by ' +
                    'default, and most slides should NOT set this -- icons belong on the content (stats/cards), ' +
                    'not stacked onto the title too. Only set it for a genuine section-divider/cover-style slide ' +
                    'where a single title icon is the whole visual.'
                },
                backgroundColor: {
                  type: 'string',
                  description:
                    'Hex slide background color -- only if the user asked for a specific theme/color. STICKY: ' +
                    'once set on a slide, it carries forward automatically to every slide after it until changed ' +
                    'again, so a deck-wide theme only needs to be set ONCE (on slide 1, usually) not repeated on ' +
                    'every single slide. Pass the literal string "none" on a later slide to explicitly go back to ' +
                    'no background instead of the sticky color.'
                },
                titleColor: { type: 'string', description: 'Hex title text color -- only if the user asked for one.' },
                titleBold: { type: 'boolean' },
                bodyColor: { type: 'string', description: 'Hex body text color -- only if the user asked for one.' },
                backgroundImage: {
                  type: 'string',
                  description:
                    'Path to an existing image file on the user\'s PC to use as a full-slide background photo/' +
                    'banner. Only a real local file the user already has -- never invent a path, and never try to ' +
                    'fetch an image from the web for this (not supported). Silently skipped if the path doesn\'t ' +
                    'exist.'
                },
                stats: {
                  type: 'array',
                  description:
                    'Optional "key figures" row -- a few big bold numbers with a short label each, drawn as ' +
                    'colored rounded cards side by side on the slide (e.g. value "3,2 M€" label "Budget", value ' +
                    '"18 mois" label "ROI", value "+35%" label "Efficacité"). Use for a metrics/KPI slide instead ' +
                    'of burying numbers in a bullet list -- this is what actually reads as a designed slide rather ' +
                    'than plain text. 2-4 stats per slide reads best. Card colors are theme-controlled, not ' +
                    'settable per card -- there is no color field here, by design (keeps every card on the same ' +
                    'brand palette instead of an arbitrary per-card color).',
                  items: {
                    type: 'object',
                    properties: {
                      value: { type: 'string', description: 'The big number/figure, e.g. "3,2 M€", "18 mois", "+35%".' },
                      label: { type: 'string', description: 'Short label under the value, e.g. "Budget d\'investissement".' },
                      icon: {
                        type: 'string',
                        description:
                          'Optional icon name shown above the value (same icon set as create_infographic -- see ' +
                          'that tool\'s description for the exact allowed list). Leave unset unless a specific ' +
                          'icon genuinely and obviously fits this figure (e.g. a clock for a delay) -- a card ' +
                          'with no icon is perfectly fine and often cleaner than a forced/unrelated one.'
                      }
                    },
                    required: ['value', 'label']
                  }
                },
                cards: {
                  type: 'array',
                  description:
                    'Optional row of DESCRIPTIVE cards -- an icon, a short bold title, and a 1-3 sentence ' +
                    'description each, drawn side by side. A strong choice for 2-4 distinct PARALLEL points, ' +
                    'categories, sectors, phases, or features that genuinely stand side by side as separate ' +
                    'items (e.g. one card per industry sector, one card per product feature). NOT automatically ' +
                    'better than plain `content` bullets -- a real test deck used cards for every single slide, ' +
                    'including ones that were really just a short sequential explanation, and it read as ' +
                    'monotonous/over-templated. Use `content` bullets instead when the points are a genuine ' +
                    'ordered/sequential list (steps, a numbered process) or when the person explicitly asked for ' +
                    'bullet points -- cards and bullets are siblings, pick whichever actually matches the ' +
                    'content\'s own shape, and vary between them across a deck rather than defaulting to cards ' +
                    'every time. 2-4 cards per slide reads best; use `stats` instead when the point IS a number ' +
                    '(a KPI/metric), not a description.',
                  items: {
                    type: 'object',
                    properties: {
                      title: { type: 'string', description: 'Short bold heading for this card, e.g. "Santé", "Planification Complexe".' },
                      description: {
                        type: 'string',
                        description: '1-3 sentences explaining this point -- real prose, not another bullet list.'
                      },
                      icon: {
                        type: 'string',
                        description:
                          'Optional lucide icon name (same set as create_infographic). Leave unset unless a ' +
                          'specific icon genuinely and obviously fits this card\'s topic -- a card with no icon ' +
                          'is perfectly fine and often cleaner than a forced/unrelated one. Never pick an icon ' +
                          'just to fill the space, and never repeat the same icon across unrelated cards.'
                      }
                    },
                    required: ['title', 'description']
                  }
                }
              }
            }
          }
        },
        required: ['path', 'slides']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'append_powerpoint',
      description:
        'Adds new slides to the END of an EXISTING PowerPoint presentation -- new slides use that SAME ' +
        'presentation\'s own theme/layout automatically, so its existing slides and look are never touched or ' +
        'reset. This is the right tool whenever the user wants to add slides to a presentation that already ' +
        'exists, as opposed to create_powerpoint, which always regenerates the whole file from scratch and would ' +
        'lose everything already in it. Fails clearly if the path doesn\'t exist yet -- use create_powerpoint ' +
        'first in that case. Saves an automatic undo checkpoint first -- undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          theme: {
            type: 'string',
            enum: ['corporate', 'modern', 'bold'],
            description:
              'Same 3 named themes as create_powerpoint -- pass whichever theme this presentation was ORIGINALLY ' +
              'created with, so new slides use matching brand colors. Defaults to "corporate" when unset, which ' +
              'will look inconsistent if the file actually uses a different theme.'
          },
          slides: {
            type: 'array',
            description:
              'Ordered list of new slides to add after the presentation\'s existing ones. Same rules as ' +
              'create_powerpoint\'s own `slides` field: don\'t default to one slide per sub-topic -- if a sub-' +
              'topic would only produce 1-2 cards/stats, merge it onto a neighboring slide instead of leaving a ' +
              'thin, mostly-empty slide. AND vary the layout per slide (`content` bullets/prose, `cards`, ' +
              '`stats`, table) based on what that slide\'s content actually is instead of defaulting to cards ' +
              'for everything -- a genuine ordered list or an explicit "bullet points" request should be plain ' +
              '`content` bullets, not cards.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                content: {
                  type: 'string',
                  description:
                    'Free-form body text for this slide -- a short intro/explanation paragraph, or several ' +
                    'bullet lines joined with \\n (NOT a JSON array -- this is a single string, unlike ' +
                    'create_word_document/create_pdf_document\'s "items" field for bullets). A fully first-class ' +
                    'layout choice on its own -- the right pick whenever the content genuinely IS a short ' +
                    'explanation or a real list of points, especially when the person explicitly asked for ' +
                    'bullet points. Can also be combined with `cards`/`stats` on the SAME slide -- e.g. a 1-2 ' +
                    'sentence intro, then a `cards` row -- both render together, in that order.'
                },
                type: {
                  type: 'string',
                  enum: ['table'],
                  description:
                    'Set to "table" for a slide that shows a real data table (a comparison, a risk/mitigation ' +
                    'grid, a schedule, a pricing matrix -- anything genuinely row/column-shaped) instead of prose ' +
                    'or cards. When set, this slide renders ONLY the table -- do not also set content/stats/cards ' +
                    'on the same slide.'
                },
                rows: {
                  type: 'array',
                  items: { type: 'array', items: { type: 'string' } },
                  description: 'Table rows, each an array of cell strings; the first row is treated as the header (only for type "table").'
                },
                headerColor: { type: 'string', description: 'Hex background color for the table\'s header row (type "table" only) -- defaults to this slide\'s own accent color when unset.' },
                icon: {
                  type: 'string',
                  description:
                    'Optional icon shown in a small colored badge next to this slide\'s title. Same icon set as ' +
                    'create_infographic -- see that tool\'s description for the exact allowed list. Left unset by ' +
                    'default, and most slides should NOT set this -- icons belong on the content (stats/cards), ' +
                    'not stacked onto the title too. Only set it for a genuine section-divider/cover-style slide ' +
                    'where a single title icon is the whole visual.'
                },
                stats: {
                  type: 'array',
                  description:
                    'Optional "key figures" row -- a few big bold numbers with a short label each, drawn as ' +
                    'colored rounded cards side by side. 2-4 stats per slide reads best. Card colors are theme-' +
                    'controlled, not settable per card.',
                  items: {
                    type: 'object',
                    properties: {
                      value: { type: 'string', description: 'The big number/figure, e.g. "3,2 M€", "18 mois", "+35%".' },
                      label: { type: 'string', description: 'Short label under the value.' },
                      icon: {
                        type: 'string',
                        description:
                          'Same icon set as create_infographic -- optional, leave unset unless a specific icon ' +
                          'genuinely and obviously fits. A card with no icon is fine.'
                      }
                    }
                  }
                },
                cards: {
                  type: 'array',
                  description:
                    'Optional row of DESCRIPTIVE cards -- an icon, a short bold title, and a 1-3 sentence ' +
                    'description each, drawn side by side. A strong choice for 2-4 distinct PARALLEL points/ ' +
                    'categories/sectors/features that genuinely stand side by side. NOT automatically better than ' +
                    'plain `content` bullets -- use bullets instead for a genuine ordered/sequential list or when ' +
                    'the person explicitly asked for bullet points; vary between the two across a deck rather ' +
                    'than defaulting to cards every time. 2-4 cards per slide reads best; use `stats` instead ' +
                    'when the point IS a number.',
                  items: {
                    type: 'object',
                    properties: {
                      title: { type: 'string', description: 'Short bold heading for this card.' },
                      description: { type: 'string', description: '1-3 sentences explaining this point -- real prose, not another bullet list.' },
                      icon: {
                        type: 'string',
                        description: 'Optional lucide icon name -- leave unset unless a specific icon genuinely and obviously fits. A card with no icon is fine.'
                      }
                    },
                    required: ['title', 'description']
                  }
                },
                backgroundColor: {
                  type: 'string',
                  description:
                    'Hex slide background color -- only if the user asked for one; otherwise the presentation\'s ' +
                    'existing theme is used as-is. STICKY across the slides being added in THIS call: once set, it ' +
                    'carries forward to the following new slides until changed again -- pass "none" to explicitly ' +
                    'go back to no added background color.'
                },
                titleColor: { type: 'string' },
                titleBold: { type: 'boolean' },
                bodyColor: { type: 'string' }
              }
            }
          }
        },
        required: ['path', 'slides']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_powerpoint_slide',
      description:
        'Replaces ONE specific existing slide (by its number) in a presentation that already exists -- the right ' +
        'tool when the person wants to fix/change one particular slide (wrong title, outdated figures, swap cards ' +
        'for a table) without touching any other slide, as opposed to append_powerpoint (adds a NEW slide at the ' +
        'end) or create_powerpoint (regenerates the ENTIRE deck from scratch, losing every other slide). Pass the ' +
        'slide\'s FULL new content the same way create_powerpoint\'s own `slides` items work (title/content/cards/' +
        'stats/type -- whatever this slide should have), not just the part that changed -- the whole slide is ' +
        'rebuilt from what you send here. Fails clearly if the slide number doesn\'t exist in the file. Saves an ' +
        'automatic undo checkpoint first -- undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          slideNumber: { type: 'number', description: 'Which slide to replace, 1-based (3 = the third slide). Must already exist -- use append_powerpoint to add a new one instead.' },
          theme: {
            type: 'string',
            enum: ['corporate', 'modern', 'bold'],
            description: 'Same 3 named themes as create_powerpoint -- pass whichever theme this presentation was ORIGINALLY created with, so the replaced slide matches the rest of the deck.'
          },
          title: { type: 'string' },
          content: {
            type: 'string',
            description: 'Free-form body text -- a short paragraph, or bullet lines joined with \\n. Same rules as create_powerpoint\'s own `content` field, including combining with `cards`/`stats`.'
          },
          type: { type: 'string', enum: ['table'], description: 'Set to "table" for a data-table slide -- see create_powerpoint\'s own `type` field.' },
          rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'Table rows (only for type "table").' },
          headerColor: { type: 'string' },
          icon: { type: 'string', description: 'Optional title icon badge -- see create_powerpoint\'s own `icon` field.' },
          backgroundColor: { type: 'string' },
          titleColor: { type: 'string' },
          titleBold: { type: 'boolean' },
          bodyColor: { type: 'string' },
          backgroundImage: { type: 'string' },
          stats: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string' },
                label: { type: 'string' },
                icon: { type: 'string' }
              },
              required: ['value', 'label']
            }
          },
          cards: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                description: { type: 'string' },
                icon: { type: 'string' }
              },
              required: ['title', 'description']
            }
          }
        },
        required: ['path', 'slideNumber']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remove_powerpoint_slide',
      description:
        'Deletes ONE specific slide (by its number) from a presentation that already exists -- the remaining ' +
        'slides shift up to fill the gap and are otherwise untouched. Fails clearly if the slide number doesn\'t ' +
        'exist, or if it\'s the only slide left in the file (a presentation can\'t have zero slides). Saves an ' +
        'automatic undo checkpoint first -- undo_last_change reverts it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          slideNumber: { type: 'number', description: 'Which slide to delete, 1-based (3 = the third slide).' }
        },
        required: ['path', 'slideNumber']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'format_powerpoint',
      description:
        'NOT AVAILABLE -- PowerPoint slides are rendered as flat images now (for reliable, always-correct layout), ' +
        'so there is no editable text run to restyle in place. Do not call this. To change how a slide looks, ' +
        'regenerate it via create_powerpoint/append_powerpoint with titleColor/titleBold/bodyColor set from the start.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          slideIndex: { type: 'number', description: '0-based index of the slide to format.' },
          shapeIndex: { type: 'number', description: '0-based index of the shape to format.' },
          style: {
            type: 'object',
            properties: {
              fontColor: { type: 'string', description: 'Hex color code.' },
              bold: { type: 'boolean' }
            }
          }
        },
        required: ['path', 'slideIndex', 'shapeIndex', 'style']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'format_word',
      description:
        'Modifies the formatting of an existing Word document.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          paragraphIndex: { type: 'number', description: '0-based index of the paragraph to format.' },
          style: {
            type: 'object',
            properties: {
              bold: { type: 'boolean' },
              fontColor: { type: 'string', description: 'Hex color code.' }
            }
          }
        },
        required: ['path', 'paragraphIndex', 'style']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_pdf_overlay',
      description:
        'Adds text or watermark overlay to an existing PDF.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          text: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' }
        },
        required: ['path', 'text', 'x', 'y']
      }
    }
  }
];
