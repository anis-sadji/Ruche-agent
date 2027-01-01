import { SHELL_NAME } from '../../platform';

export const RUCHE_CODE_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'code_read_file',
      description: 'Reads a file with line numbers (like "42\\tconst x = 1"). For a large file, pass offset/limit to read a range instead of the whole thing.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          offset: { type: 'number', description: 'First line to read (1-indexed). Defaults to the start of the file.' },
          limit: { type: 'number', description: 'Max number of lines to read. Defaults to the whole file.' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'code_write_file',
      description:
        'Creates a new file, or completely overwrites an existing one, with the given content. For an existing ' +
        'file you are only partially changing, prefer code_edit_file instead -- overwriting the whole file risks ' +
        'losing parts you did not mean to touch.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'code_edit_file',
      description:
        'Makes a surgical change to an existing file: replaces one exact occurrence of old_string with new_string. ' +
        'old_string must match the file\'s CURRENT real content exactly (read the file first with code_read_file) ' +
        'and must be unique in the file -- include enough surrounding lines for that -- unless replace_all is set, ' +
        'in which case every occurrence is replaced. Refused (not silently ignored) if old_string is not found or ' +
        'is ambiguous, so you always know whether the edit actually happened.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_string: { type: 'string' },
          new_string: { type: 'string' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring exactly one. Defaults to false.' }
        },
        required: ['path', 'old_string', 'new_string']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'code_glob',
      description: 'Finds files by name pattern (e.g. "**/*.ts", "src/**/*.test.js"). Results are sorted newest-modified first. node_modules/.git/dist/build are always excluded.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          path: { type: 'string', description: 'Directory to search from. Defaults to the project directory given in your task.' }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'code_grep',
      description: 'Searches file CONTENTS with a regular expression across a directory. node_modules/.git/dist/build are always excluded.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'A regular expression, e.g. "function\\\\s+handleSubmit".' },
          path: { type: 'string', description: 'Directory to search from. Defaults to the project directory given in your task.' },
          glob: { type: 'string', description: 'Restrict to files matching this glob, e.g. "**/*.ts". Defaults to every file.' },
          output_mode: { type: 'string', enum: ['files_with_matches', 'content', 'count'], description: 'Defaults to "files_with_matches".' },
          ignore_case: { type: 'boolean' }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'code_run_command',
      description:
        `Runs a shell command (${SHELL_NAME}) -- ` +
        'install dependencies, build, run tests/lint, use git, start/stop a ' +
        'process, anything a terminal can do. The result always starts with "[exit code: N]" -- 0 means success, ' +
        'anything else (including "timeout") means it failed; read that marker, do not guess success/failure from ' +
        'the output text alone. ALWAYS run the project\'s build/test/lint command after making changes and check ' +
        'this exit code before telling the person the task is done.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          full_access: {
            type: 'boolean',
            description: 'Set only when the task needs the command to change something outside the project folder and temporary files: another folder, a global install, another program.'
          },
          allow_network: {
            type: 'boolean',
            description: 'Only matters when commands run isolated: gives this one internet access, e.g. to install a package. The person is asked first.'
          },
          cwd: { type: 'string', description: 'Working directory. Defaults to the project directory given in your task.' },
          timeout_ms: { type: 'number', description: 'Defaults to 120000 (2 min), capped at 600000 (10 min) -- raise it for a slow install/build.' },
          secrets: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Names of stored secrets a script or program reads from its environment on its own. Not needed for ' +
              'secrets the command already names, e.g. $env:MY_KEY. Request only what the task requires.'
          }
        },
        required: ['command']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'sandbox_run_command',
      description:
        'Runs a shell command INSIDE a disposable Docker container instead of directly on the real machine -- the ' +
        "real project files are mounted READ-ONLY, so whatever the command does (even something destructive or " +
        "unexpected) can never touch them. Prefer this over code_run_command whenever you are not fully sure a " +
        "command is safe/reversible, or you just want to test/experiment with something without committing to the " +
        "real project yet (e.g. trying an unfamiliar CLI flag, testing an untrusted script, experimenting with a " +
        "package you're not sure about). Since the mount is read-only, anything the command needs to persist must " +
        "be reported in its own output -- it cannot write back to the real project. Requires Docker Desktop to be " +
        "running; refuses clearly if it isn't, so you can fall back to code_run_command for anything you've judged " +
        'genuinely safe. The container has no network access and .env files appear empty in it, unless allow_network ' +
        'is set for the network (the person is then asked to agree first).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          allow_network: { type: 'boolean', description: 'Gives the container internet access, e.g. to install a package. Defaults to false.' },
          project_path: { type: 'string', description: 'Real project directory to mount read-only into the container. Defaults to the project directory given in your task.' },
          image: { type: 'string', description: 'Docker image to run the command in, e.g. "python:3.12", "golang:1.22". Defaults to "node:20".' },
          timeout_ms: { type: 'number', description: 'Defaults to 120000 (2 min), capped at 600000 (10 min).' }
        },
        required: ['command']
      }
    }
  }
];
