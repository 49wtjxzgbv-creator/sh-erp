/**
 * Builds the reference set the Mini App ships with (2026-12-07): one
 * fingerprint per catalogue photo, plus a thumbnail and the fields needed to
 * show a result.
 *
 * Photos only, by measurement rather than preference. Adding 5736 rendered
 * viewpoints moved top-1 from 79.7% to 80.5% and won only 2 of 302 correct
 * hits, while making the download ten times bigger — a clean synthetic render
 * simply does not look like a real photo of a scratched part on a bench. The
 * render pipeline is kept (render-views.mjs) for the day real usage shows
 * people failing on odd angles, which is the one thing this measurement could
 * not test.
 *
 * Output is a static artifact, not a database table or an endpoint: matching
 * happens entirely on the phone, so the server has no part to play at scan
 * time and nothing here can fall over under load.
 *
 *   int8 vectors   — cosine on normalised vectors survives 8-bit quantisation
 *                    comfortably, and it cuts the download by 4x
 *   64px thumbs    — enough to recognise a part in a results list at a glance
 */
import { pipeline, env, RawImage } from '@xenova/transformers';
import sharp from '/Users/illa/sh-erp/frontend/node_modules/sharp/dist/index.cjs';
import fs from 'node:fs/promises';
import path from 'node:path';

env.allowLocalModels = false;
const IMG_CACHE = path.resolve('./img-cache');
const VEC_CACHE = path.resolve('./vec-cache');
const OUT_DIR = '/Users/illa/sh-erp/frontend/public/models';
const DIMS = 512;

function normalise(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
}

/** Normalised components live in [-1,1]; a plain linear map to int8 keeps cosine error far below the gaps that decide a match. */
function quantise(vec) {
  const out = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(vec[i] * 127)));
  return out;
}

async function photoBytes(photo) {
  const file = path.join(IMG_CACHE, `${photo.fileId}.bin`);
  try {
    return await fs.readFile(file);
  } catch {
    const res = await fetch(photo.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(file, buf);
    return buf;
  }
}

async function cachedVector(key, bytes, extractor) {
  const file = path.join(VEC_CACHE, `${key}.f32`);
  try {
    const buf = await fs.readFile(file);
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  } catch {
    const image = await RawImage.fromBlob(new Blob([bytes]));
    const out = await extractor(image);
    const vec = normalise(out.data);
    await fs.writeFile(file, Buffer.from(vec.buffer));
    return vec;
  }
}

async function main() {
  await fs.mkdir(VEC_CACHE, { recursive: true });
  await fs.mkdir(OUT_DIR, { recursive: true });
  const items = JSON.parse(await fs.readFile('./manifest.json', 'utf8'));
  const extractor = await pipeline('image-feature-extraction', 'Xenova/clip-vit-base-patch32', { quantized: true });

  const vectors = [];
  const refs = [];
  const thumbs = {};
  let done = 0, failed = 0;

  for (const item of items) {
    for (const photo of item.photos) {
      try {
        const bytes = await photoBytes(photo);
        vectors.push(quantise(await cachedVector(`p_${photo.fileId}`, bytes, extractor)));
        // One thumbnail per ITEM, not per photo — the list shows the part, and
        // a second angle of the same part adds download for no recognition.
        if (!thumbs[item.id]) {
          thumbs[item.id] = (await sharp(bytes).resize(64, 64, { fit: 'inside' }).jpeg({ quality: 62 }).toBuffer()).toString('base64');
        }
        refs.push(item.id);
      } catch { failed++; }
      if (++done % 100 === 0) console.log(`  ${done}`);
    }
  }

  // Vectors are a flat binary block; `refs[i]` says which item row i belongs to.
  const blob = Buffer.alloc(vectors.length * DIMS);
  vectors.forEach((v, i) => Buffer.from(v.buffer).copy(blob, i * DIMS));
  await fs.writeFile(path.join(OUT_DIR, 'catalog-vectors.bin'), blob);

  const index = {
    dims: DIMS,
    count: vectors.length,
    refs,
    items: Object.fromEntries(
      items
        .filter((i) => thumbs[i.id])
        .map((i) => [i.id, { kind: i.kind, article: i.article, name: i.name, thumb: thumbs[i.id] }]),
    ),
  };
  await fs.writeFile(path.join(OUT_DIR, 'catalog-index.json'), JSON.stringify(index));

  const vecKb = (blob.length / 1024).toFixed(0);
  const idxKb = (JSON.stringify(index).length / 1024).toFixed(0);
  console.log(`\n${vectors.length} fingerprints over ${Object.keys(index.items).length} items (${failed} failed)`);
  console.log(`catalog-vectors.bin ${vecKb} KB  +  catalog-index.json ${idxKb} KB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
