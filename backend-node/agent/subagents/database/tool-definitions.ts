export const DATABASE_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'db_connect',
      description:
        'Opens a connection to a real database and keeps it open under an alias for the other db_* tools to use. ' +
        'Either give connection_string (a full URL, e.g. "postgres://user:pass@host:5432/dbname"), or the ' +
        'discrete host/port/user/password/database fields. For sqlite, give "file" instead (a path to a .sqlite/' +
        '.db file, or ":memory:" for a throwaway in-memory database).',
      parameters: {
        type: 'object',
        properties: {
          driver: { type: 'string', enum: ['postgres', 'mysql', 'mssql', 'sqlite'] },
          alias: { type: 'string', description: 'Name to refer to this connection by in other calls. Defaults to "default".' },
          connection_string: { type: 'string' },
          host: { type: 'string' },
          port: { type: 'number' },
          user: { type: 'string' },
          password: { type: 'string' },
          database: { type: 'string' },
          file: { type: 'string', description: 'sqlite only: path to the .sqlite/.db file, or ":memory:".' }
        },
        required: ['driver']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'db_list_connections',
      description: 'Lists every currently open database connection (alias + driver).',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'db_disconnect',
      description: 'Closes a database connection.',
      parameters: { type: 'object', properties: { alias: { type: 'string', description: 'Defaults to "default".' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'db_list_tables',
      description: 'Lists every table in the connected database.',
      parameters: {
        type: 'object',
        properties: {
          alias: { type: 'string', description: 'Which connection to use. Defaults to "default".' },
          schema: { type: 'string', description: 'Schema name (Postgres/SQL Server only). Defaults to "public"/"dbo".' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'db_describe_table',
      description: "Shows one table's columns, their types, nullability, and default values.",
      parameters: {
        type: 'object',
        properties: {
          alias: { type: 'string', description: 'Defaults to "default".' },
          table: { type: 'string' },
          schema: { type: 'string' }
        },
        required: ['table']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'db_query',
      description:
        'Runs any real SQL statement (SELECT, INSERT, UPDATE, DELETE, CREATE TABLE, ...) against a connected ' +
        'database. For a SELECT, returns the actual rows. For anything else, returns how many rows were affected. ' +
        'Use db_describe_table first if you are not sure of a table\'s real column names -- do not guess them.',
      parameters: {
        type: 'object',
        properties: {
          alias: { type: 'string', description: 'Defaults to "default".' },
          sql: { type: 'string' },
          params: {
            type: 'array',
            items: {},
            description:
              'Optional positional parameters for a parameterized query (safer than string-concatenating values ' +
              'into sql). Use a plain "?" placeholder in sql for each one, e.g. "INSERT INTO t (name) VALUES (?)" ' +
              '-- the SAME "?" syntax regardless of database engine (never @p0, $1, or other engine-native syntax), ' +
              'it is translated automatically per engine.'
          }
        },
        required: ['sql']
      }
    }
  }
];
