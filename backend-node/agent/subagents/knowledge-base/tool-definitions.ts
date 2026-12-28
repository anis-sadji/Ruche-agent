export const KNOWLEDGE_BASE_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'kb_index_path',
      description:
        'Adds a file, or every supported file in a folder (recursively, up to 500 files per call), to the ' +
        "person's personal knowledge base -- extracts real text and makes it searchable by MEANING across ALL " +
        'previously indexed documents, not just this one. Persists across conversations (it is not cleared when ' +
        'this conversation ends). Supported: .pdf, .docx, .txt, .md, .rtf, .odt, .pptx, .odp -- NOT spreadsheets/' +
        'CSV (use call_file_analysis_agent for structured/tabular data instead) and not images. Re-indexing the ' +
        'same file replaces its old content, so it is safe to call again after a file changes.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'A file or folder path.' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'kb_search',
      description:
        'Searches EVERY document already added via kb_index_path by meaning (not exact keyword matching) and ' +
        'returns the most relevant passage from each of the best-matching documents, with the real file path and ' +
        'a relevance percentage. Use this FIRST when the person asks something that could be answered by one of ' +
        'their own documents but they do not say which one. If a returned passage looks promising but is cut ' +
        'short, use read_file on its real path to read the rest of that specific document.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          top_files: { type: 'number', description: 'How many distinct documents to return. Defaults to 5, capped at 10.' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'kb_list_indexed',
      description: 'Lists every file currently in the personal knowledge base, with how many passages each contributed. Use this to check what is already indexed before re-indexing, or when the person asks what you know about.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'kb_remove_indexed',
      description: 'Removes a specific file, or every file under a folder, from the personal knowledge base -- e.g. because it was indexed by mistake or is now outdated.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'The exact file or folder path to remove, as it appears in kb_list_indexed.' } },
        required: ['path']
      }
    }
  }
];
