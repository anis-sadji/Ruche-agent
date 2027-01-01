// Runs after every `npm install`. The AI libraries ship files for every system
// and graphics card; this removes the ones this computer cannot use. Nothing
// here changes what the app does: each removed part has no use here.
const fs = require('fs');
const path = require('path');

const modules = path.join(__dirname, '..', 'node_modules');
const { platform, arch } = process;

// CUDA only works with an NVIDIA card and its driver. Other cards use Vulkan,
// which stays. Running `npm install` again brings CUDA back after a change.
function hasNvidiaDriver() {
  const signs =
    platform === 'win32'
      ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvcuda.dll')]
      : ['/proc/driver/nvidia/version', '/dev/nvidiactl', '/dev/dxg'];
  return signs.some((file) => fs.existsSync(file));
}

function list(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : [];
}

const unused = [];

for (const dir of list(path.join(modules, '@node-llama-cpp'))) {
  const name = path.basename(dir);
  const otherProcessor = name.startsWith('win-') && !name.startsWith(`win-${arch}`);
  if (otherProcessor || (name.includes('-cuda') && !hasNvidiaDriver())) unused.push(dir);
}

// One folder per system, then one per processor.
for (const version of list(path.join(modules, 'onnxruntime-node', 'bin'))) {
  for (const system of list(version)) {
    if (path.basename(system) !== platform) unused.push(system);
    else unused.push(...list(system).filter((dir) => path.basename(dir) !== arch));
  }
}

// For web pages. In Node, Transformers.js uses onnxruntime-node.
if (fs.existsSync(path.join(modules, 'onnxruntime-node'))) unused.push(path.join(modules, 'onnxruntime-web'));

for (const dir of unused) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    // A file in use must not make the install fail.
    console.warn(`Could not remove ${dir}: ${error.message}`);
  }
}
