/**
 * Renders each part's 3D model from many angles, so a camera frame taken from
 * an unfamiliar side still has something close to match against.
 *
 * This is the half of the problem photos cannot solve: a photo captures ONE
 * viewpoint, and the held-out measurement on this catalogue (79.7% top-1)
 * was done entirely against single-viewpoint photos. 240 of the 417 parts
 * carry a GLB, and a model can be looked at from wherever we like.
 *
 * Runs on a workstation, never on the production box — that is a single vCPU
 * serving the live app, and this spins up a headless browser.
 *
 *   node render-views.mjs            # all models
 *   node render-views.mjs 20         # first 20, for a quick look
 */
import { chromium } from '/Users/illa/sh-erp/backend/node_modules/playwright/index.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';

const OUT = path.resolve('./renders');
const MODEL_VIEWER = '/Users/illa/sh-erp/frontend/node_modules/@google/model-viewer/dist/model-viewer-umd.min.js';
const LIMIT = process.argv[2] ? Number(process.argv[2]) : Infinity;

/**
 * 12 angles around the part at two heights. Enough that any handheld view is
 * within ~15° of a reference, without multiplying the embedding work for
 * near-duplicate frames. The two elevations matter more than more azimuths:
 * parts get picked up and looked at from above far more often than edge-on.
 */
const AZIMUTHS = Array.from({ length: 12 }, (_, i) => i * 30);
const ELEVATIONS = [15, 70];
const SIZE = 384; // generous for a 224px model input, leaves room to crop

/** model-viewer has to come from a real origin — file:// breaks its module loading. */
async function serveLib() {
  const js = await fs.readFile(MODEL_VIEWER, 'utf8');
  const server = http.createServer((req, res) => {
    if (req.url === '/mv.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(js);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><body style="margin:0;background:#fff">
        <script src="/mv.js"></script>
        <model-viewer id="mv" style="width:${SIZE}px;height:${SIZE}px;background:#fff"
          disable-zoom interaction-prompt="none" shadow-intensity="0"></model-viewer>
      </body></html>`);
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

async function main() {
  const items = JSON.parse(await fs.readFile('./manifest.json', 'utf8'));
  const withModel = items.filter((i) => i.model).slice(0, LIMIT);
  console.log(`${withModel.length} parts with a model, ${AZIMUTHS.length * ELEVATIONS.length} views each`);
  await fs.mkdir(OUT, { recursive: true });

  const { server, port } = await serveLib();
  const browser = await chromium.launch({ args: ['--no-sandbox', '--use-gl=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => customElements.get('model-viewer') !== undefined, null, { timeout: 30000 });

  const index = [];
  let done = 0, failed = 0;
  for (const item of withModel) {
    const dir = path.join(OUT, item.id);
    try {
      // Loading is the slow part, so it happens ONCE per part and every angle
      // is then just a camera move on the already-loaded model.
      const loaded = await page.evaluate(async (url) => {
        const mv = document.getElementById('mv');
        mv.src = url;
        await new Promise((res, rej) => {
          const ok = () => { cleanup(); res(); };
          const bad = () => { cleanup(); rej(new Error('model failed to load')); };
          const cleanup = () => { mv.removeEventListener('load', ok); mv.removeEventListener('error', bad); };
          mv.addEventListener('load', ok);
          mv.addEventListener('error', bad);
          setTimeout(bad, 25000);
        });
        return true;
      }, item.model.url);
      if (!loaded) throw new Error('not loaded');

      await fs.mkdir(dir, { recursive: true });
      for (const elevation of ELEVATIONS) {
        for (const azimuth of AZIMUTHS) {
          const shot = await page.evaluate(async ({ az, el }) => {
            const mv = document.getElementById('mv');
            mv.cameraOrbit = `${az}deg ${el}deg auto`;
            // `auto` radius reframes to the part's own size, so a 3 m conveyor
            // and a 2 cm bush both fill the frame the same way — otherwise one
            // would be a speck and the other cropped.
            mv.jumpCameraToGoal();
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            // model-viewer's canvas is transparent, and transparency encodes as
            // BLACK in a JPEG — which would make every reference view a dark
            // silhouette, nothing like the light-background photos these get
            // compared against. Composite onto white first.
            const src = mv.toDataURL('image/png');
            const img = new Image();
            await new Promise((r) => { img.onload = r; img.src = src; });
            const c = document.createElement('canvas');
            c.width = img.width; c.height = img.height;
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0);
            return c.toDataURL('image/jpeg', 0.85);
          }, { az: azimuth, el: elevation });

          const file = path.join(dir, `${elevation}_${azimuth}.jpg`);
          await fs.writeFile(file, Buffer.from(shot.split(',')[1], 'base64'));
          index.push({ kind: item.kind, id: item.id, article: item.article, name: item.name, file, source: 'render' });
        }
      }
      done++;
      if (done % 10 === 0) console.log(`  rendered ${done}/${withModel.length}`);
    } catch (err) {
      failed++;
      if (failed <= 5) console.log(`  skip ${item.article}: ${err.message}`);
    }
  }

  await browser.close();
  server.close();
  await fs.writeFile('./renders-index.json', JSON.stringify(index));
  console.log(`\ndone: ${done} parts rendered, ${failed} failed, ${index.length} reference views written`);
}

main().catch((e) => { console.error(e); process.exit(1); });
