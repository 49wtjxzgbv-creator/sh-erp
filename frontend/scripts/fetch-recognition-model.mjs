/**
 * Puts the part-recognition model and its WASM runtime under `public/` so the
 * Mini App loads BOTH from our own domain (2026-12-07).
 *
 * `@xenova/transformers` otherwise reaches out to two different third-party
 * hosts at runtime: huggingface.co for the model weights and the jsdelivr CDN
 * for the onnxruntime WASM. On a real device inside Telegram's WebView that
 * failed with a bare "undefined is not an object (evaluating 'Object.keys(a)')"
 * — the symptom of a config that never arrived, identical whichever of the two
 * was blocked. Serving both ourselves removes the guesswork and the
 * dependency: no third party can break part lookup on the shop floor, and the
 * files sit behind the same TLS/origin the app already uses.
 *
 * Downloaded, not committed: ~95 MB of binary has no business in git. The
 * build runs this first (see package.json), and `ops/build-frontend-local.sh`
 * rsyncs the result to the server along with everything else — so a fresh
 * clone still produces a complete, self-contained bundle. Existing files are
 * left alone, which keeps repeat builds offline-friendly and instant.
 *
 * Only the VISION half of CLIP is fetched. Text embeddings would double the
 * download for nothing: this feature compares a camera frame against catalogue
 * images, never against words.
 */
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = path.resolve(import.meta.dirname, '..');
const MODEL_ID = 'Xenova/clip-vit-base-patch32';
const MODEL_DIR = path.join(ROOT, 'public', 'models', MODEL_ID);
const ORT_DIR = path.join(ROOT, 'public', 'models', 'ort');

/** Paths are relative to the model repo root and must keep that layout — transformers.js builds the URL from them itself. */
const MODEL_FILES = ['config.json', 'preprocessor_config.json', 'onnx/vision_model_quantized.onnx'];

/**
 * iOS Safari gives us no SharedArrayBuffer without COOP/COEP headers, so the
 * threaded builds can never load there — only the single-threaded ones are
 * worth shipping. `ort-wasm-simd.wasm` is what actually gets used; plain
 * `ort-wasm.wasm` is the fallback for anything without SIMD.
 */
const ORT_FILES = ['ort-wasm-simd.wasm', 'ort-wasm.wasm'];

/**
 * The library's own prebuilt browser bundle, served as a plain static file.
 *
 * Importing `@xenova/transformers` through the npm package instead made
 * Next's bundler produce a build whose ONNX runtime threw
 * "undefined is not an object (evaluating 'Object.keys(a)')" the moment the
 * module initialised — before a single model file was requested (confirmed
 * from the server access log: the phone fetched nothing under /models/).
 * Shipping the vendor's own already-working bundle takes the bundler out of
 * the equation entirely rather than fighting it.
 */
const LIB_FILE = 'transformers.min.js';

async function exists(file) {
  try {
    const stat = await fs.stat(file);
    return stat.size > 0;
  } catch {
    return false;
  }
}

async function download(url, dest) {
  if (await exists(dest)) {
    console.log(`  = ${path.relative(ROOT, dest)} (вже є)`);
    return;
  }
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  // Streamed rather than buffered: the ONNX weights are ~85 MB and there is no
  // reason to hold that in memory on a build machine.
  await streamPipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  const { size } = await fs.stat(dest);
  console.log(`  + ${path.relative(ROOT, dest)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

async function copyFromNodeModules(name, dest, pkg = 'onnxruntime-web') {
  if (await exists(dest)) {
    console.log(`  = ${path.relative(ROOT, dest)} (вже є)`);
    return;
  }
  // Copied from the installed package rather than downloaded, so the runtime
  // can never drift from the version transformers.js was built against.
  const src = path.join(ROOT, 'node_modules', pkg, 'dist', name);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
  const { size } = await fs.stat(dest);
  console.log(`  + ${path.relative(ROOT, dest)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

async function main() {
  console.log('Модель розпізнавання деталей -> public/models');
  for (const file of MODEL_FILES) {
    await download(`https://huggingface.co/${MODEL_ID}/resolve/main/${file}`, path.join(MODEL_DIR, file));
  }
  for (const file of ORT_FILES) {
    await copyFromNodeModules(file, path.join(ORT_DIR, file));
  }
  await copyFromNodeModules(LIB_FILE, path.join(ROOT, 'public', 'models', LIB_FILE), '@xenova/transformers');
  console.log('Готово.');
}

main().catch((err) => {
  console.error('Не вдалося підготувати модель:', err.message);
  process.exit(1);
});
