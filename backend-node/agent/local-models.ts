import path from 'path';
import { BACKEND_DIR } from '../app-paths';

// The local AI models (semantic search and voice) share one library and one
// folder. Loading two versions of ONNX Runtime in the same process makes the
// second one fail, and the library's default folder is inside node_modules,
// which an `npm install` empties.
export async function loadTransformers() {
  // @ts-ignore -- not installed by the light install, see scripts/install-light.js
  const transformers = await import('@huggingface/transformers');
  transformers.env.cacheDir = path.join(BACKEND_DIR, 'embedding') + path.sep;
  return transformers;
}
