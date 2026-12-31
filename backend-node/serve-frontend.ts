import express, { type Express } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { REPO_DIR } from './app-paths';

const BUILD_DIR = path.join(REPO_DIR, 'frontend-svelte', 'build');

// Serves the compiled interface from the backend's own port, so the app runs
// as a single process. Without a build (development with `npm run dev`, where
// Vite serves the interface) this does nothing.
export function serveFrontend(app: Express): boolean {
  const page = path.join(BUILD_DIR, '200.html');
  if (!fs.existsSync(page)) return false;

  app.use(express.static(BUILD_DIR, { index: false }));
  // Any other address is a page of the interface, except the API and missing
  // build files: those must stay a 404 instead of returning HTML.
  app.get(/^\/(?!api\/|ws\/|_app\/)/, (_req, res) => res.sendFile(page));
  return true;
}
