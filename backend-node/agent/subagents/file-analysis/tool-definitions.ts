export const FILE_ANALYSIS_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'list_file_sheets',
      description:
        'Lists the sheets/tables inside a container file before analyzing one of them -- sheet names for Excel/' +
        'ODS (.xlsx/.xlsm/.xls/.xlsb/.ods/.odt), table names for a SQLite database (.db/.sqlite/.sqlite3), or ' +
        'table indexes for an HTML file with multiple <table> elements. For a file with a single table (CSV/TSV/' +
        'txt/JSON/XML/Stata/SAS), says so directly -- call analyze_file right away, no sheet/table needed.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to the file.' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'analyze_file',
      description:
        'Loads a data file and returns a real exploratory analysis: row/column count, each column\'s type, missing-' +
        'value count, and -- for numeric columns -- mean/min/max/std plus a count of statistical outliers (IQR ' +
        'method), or -- for text columns -- the 5 most frequent values. Also returns the first 5 rows as a sample. ' +
        'Supports: .csv/.tsv/.txt (delimiter auto-detected), .json, .xlsx/.xlsm/.xls/.xlsb, .ods/.odt, .db/.sqlite/' +
        '.sqlite3, .dta (Stata), .sas7bdat/.xpt (SAS), .xml, .html/.htm (first <table> by default). This is the ' +
        'first tool to call on any new file -- use its findings (column names, real value ranges) before calling ' +
        'aggregate_file_data or filter_file_data with real column names instead of guessing them.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path to the file.' },
          sheet: {
            type: 'string',
            description:
              'Which sheet/table/table-index to read, for a file that has more than one (see list_file_sheets). ' +
              'Ignored for single-table formats.'
          }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'aggregate_file_data',
      description:
        'Groups rows by one column and aggregates another -- e.g. total spend per category, average score per ' +
        'team, number of orders per customer. Use the exact column names returned by analyze_file. Results are ' +
        'sorted from largest to smallest.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path to the file.' },
          sheet: { type: 'string', description: 'Sheet/table name, for a multi-sheet/multi-table file.' },
          group_by: { type: 'string', description: 'Exact column name to group rows by.' },
          value_column: { type: 'string', description: 'Exact column name to aggregate. Not needed when agg is "count".' },
          agg: { type: 'string', enum: ['sum', 'mean', 'count', 'min', 'max', 'median'], description: 'Aggregation to apply within each group.' }
        },
        required: ['path', 'group_by', 'agg']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'filter_file_data',
      description:
        'Returns the rows matching a condition -- e.g. find outliers, a specific date range, or rows above/below ' +
        'a threshold. The query uses pandas query syntax (a safe expression subset, not arbitrary code), e.g. ' +
        '\'amount > 1000\', \'category == "food" and amount < 0\', \'date >= "2026-01-01"\'. Use the exact column ' +
        'names returned by analyze_file. Capped at 200 rows returned per call -- narrow the query further if there ' +
        'are more real matches than that.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path to the file.' },
          sheet: { type: 'string', description: 'Sheet/table name, for a multi-sheet/multi-table file.' },
          query: { type: 'string', description: 'A pandas query expression, e.g. \'amount > 100 and category == "food"\'.' },
          limit: { type: 'number', description: 'Max rows to return. Defaults to 50, capped at 200.' }
        },
        required: ['path', 'query']
      }
    }
  }
];
