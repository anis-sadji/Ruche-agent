export const FILE_ORGANIZER_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'organize_scan_folder',
      description:
        'Lists every file in a folder with real facts to classify it by -- extension, size, last-modified date, ' +
        'and, when possible, a short REAL content preview (first ~220 characters of extracted text for documents, ' +
        'or pixel dimensions for images) so you can decide a sensible category from the actual content, not just ' +
        'the filename. Always call this FIRST, before proposing any reorganization plan -- never guess file ' +
        'contents from names alone.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'The folder to scan.' },
          recursive: { type: 'boolean', description: 'Include subfolders too. Defaults to false (top level only).' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'organize_move_files',
      description:
        'Moves/renames one or more files to new paths (creating destination folders as needed) -- this is how you ' +
        'actually apply a reorganization plan you decided after organize_scan_folder. SAFE BY DEFAULT: unless ' +
        'dry_run is explicitly set to false, nothing is actually touched on disk -- it only reports what WOULD ' +
        'happen (which moves are valid, which would conflict with an existing different file at the destination). ' +
        'Always run once with dry_run left at its default first, show the plan to the person, and only call again ' +
        'with dry_run:false after they confirm. A destination that already has a different file is never ' +
        'overwritten -- that specific move is skipped and reported as a conflict instead.',
      parameters: {
        type: 'object',
        properties: {
          moves: {
            type: 'array',
            description: 'The file moves to perform.',
            items: {
              type: 'object',
              properties: {
                from: { type: 'string', description: 'Real current path of the file.' },
                to: { type: 'string', description: 'Real destination path (including the new filename).' }
              },
              required: ['from', 'to']
            }
          },
          dry_run: { type: 'boolean', description: 'Defaults to true (simulate only). Set to false to actually move the files.' }
        },
        required: ['moves']
      }
    }
  }
];
