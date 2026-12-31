// Starts the whole app on a single port. The interface and the backend are
// compiled first, but only when their sources are newer than the last build.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const backend = path.join(__dirname, '..');
const frontend = path.join(backend, '..', 'frontend-svelte');
// Everything in backend-node/ that is not part of the compiled code.
const NOT_SOURCES = ['node_modules', 'dist', 'models', 'embedding', 'ocr-cache', 'vendor', 'scripts', 'tests'];

// Folders count too: deleting a file only changes the date of its folder.
function newestChange(target) {
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(stat.mtimeMs, ...fs.readdirSync(target).map((name) => newestChange(path.join(target, name))));
}

function isOutdated(output, sources) {
  if (!fs.existsSync(output)) return true;
  const builtAt = fs.statSync(output).mtimeMs;
  return sources.filter((source) => fs.existsSync(source)).some((source) => newestChange(source) > builtAt);
}

function buildFrontend() {
  const inFrontend = (...parts) => path.join(frontend, ...parts);
  const sources = ['src', 'static', 'package.json', 'vite.config.ts', '.env'].map((name) => inFrontend(name));
  if (!isOutdated(inFrontend('build', '200.html'), sources)) return;

  // An update can add a dependency that the last install did not know about.
  const { dependencies, devDependencies } = JSON.parse(fs.readFileSync(inFrontend('package.json'), 'utf8'));
  const missing = Object.keys({ ...dependencies, ...devDependencies }).filter(
    (name) => !fs.existsSync(inFrontend('node_modules', name))
  );
  const run = (...args) => execFileSync(process.execPath, args, { cwd: frontend, stdio: 'inherit' });
  if (missing.length > 0) {
    console.log(`Installing the interface dependencies (${missing.join(', ')})...`);
    run(process.env.npm_execpath, 'install');
  }
  console.log('Building the interface...');
  run(inFrontend('node_modules', 'vite', 'bin', 'vite.js'), 'build');
}

function buildBackend() {
  const dist = path.join(backend, 'dist');
  const sources = fs.readdirSync(backend).filter((name) => !NOT_SOURCES.includes(name));
  if (!isOutdated(path.join(dist, 'server.js'), sources.map((name) => path.join(backend, name)))) return;

  console.log('Compiling the backend...');
  fs.rmSync(dist, { recursive: true, force: true });
  const tsc = path.join(backend, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: backend, stdio: 'inherit' });
}

if (!process.env.npm_execpath) {
  console.error('Run this with: npm run app');
  process.exit(1);
}
buildFrontend();
buildBackend();
require('../dist/server.js');
