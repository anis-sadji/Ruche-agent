import path from 'path';
import os from 'os';
import fs from 'fs';

// Single source of truth for where Ruche Agent stores its local data
// (SQLite DB, checkpoints, per-conversation workspace folders).
const dataDir = path.join(os.homedir(), '.ruche-agent');
fs.mkdirSync(dataDir, { recursive: true });

export const DATA_DIR = dataDir;
