import * as path from 'path';

// The backend runs either from its sources (ts-node) or compiled into dist/.
// Files that are not compiled (skills, templates, model caches...) stay where
// they are, so their paths start from here rather than from __dirname.
export const BACKEND_DIR = path.basename(__dirname) === 'dist' ? path.dirname(__dirname) : __dirname;
export const REPO_DIR = path.dirname(BACKEND_DIR);
