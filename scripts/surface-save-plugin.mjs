import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePNG } from './png-encode.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const surfaceDir = path.join(root, 'public', 'surface');

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(data)); } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

// A 2-channel (R,G) byte buffer, as the browser holds it, expanded to the
// 3-channel RGB encodePNG needs — same "wastes a third of the file" trade
// scripts/bake-surface.mjs already made, so a hand-painted tile's PNG is
// byte-for-byte the same shape a re-bake would produce.
function toRGB(rg, texels) {
  const rgb = new Uint8Array(texels * texels * 3);
  for (let p = 0, q = 0; p < rg.length; p += 2, q += 3) {
    rgb[q] = rg[p];
    rgb[q + 1] = rg[p + 1];
  }
  return rgb;
}

// Whether a full texel buffer pair is now, in fact, uniform — the same check
// src/surface-tiles.js's scanSurfaceTileUniform does client-side, duplicated
// here (rather than imported) because that module drags in THREE and browser
// APIs (canvas, DataTexture) that don't exist under Node. Deciding this
// server-side, from the bytes actually received, is the source of truth for
// what gets written — not whatever the client's own bookkeeping believes —
// so a client bug can't leave a stale painted-looking tile with no files, or
// vice versa.
function scanUniform(idRG, blendRG) {
  const first = idRG[0];
  for (let p = 0; p < idRG.length; p += 2) {
    if (idRG[p] !== first || idRG[p + 1] !== first || blendRG[p] !== 0) return null;
  }
  return first;
}

// Dev-only write path for the in-browser surface paint brush (task 39 Part
// C). Same constraints as terrain-save-plugin.mjs: only ever registered for
// `vite`/`npm run dev` (vite.config.js: `command === 'serve'`), path-
// restricted to public/surface/, one dirty tile per request.
export function surfaceSavePlugin() {
  return {
    name: 'surface-save',
    configureServer(server) {
      server.middlewares.use('/__surface/save', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'POST only' });
          return;
        }
        try {
          const { x, z, texels, idBase64, blendBase64 } = await readJsonBody(req);
          if (![x, z, texels].every(Number.isInteger) || x < 0 || z < 0 || texels <= 0) {
            throw new Error('Invalid tile coordinates');
          }
          const idFile = `id-${x}-${z}.png`;
          const blendFile = `blend-${x}-${z}.png`;
          const idPath = path.join(surfaceDir, idFile);
          const blendPath = path.join(surfaceDir, blendFile);
          // Belt-and-braces, as terrain-save-plugin.mjs does: the filenames
          // above are built only from validated non-negative integers and
          // can't contain a path separator, but refuse outside the dir anyway.
          if (path.dirname(idPath) !== surfaceDir || path.dirname(blendPath) !== surfaceDir) {
            throw new Error('Refusing to write outside public/surface/');
          }

          const idRG = new Uint8Array(Buffer.from(idBase64, 'base64'));
          const blendRG = new Uint8Array(Buffer.from(blendBase64, 'base64'));
          const expected = texels * texels * 2;
          if (idRG.length !== expected || blendRG.length !== expected) {
            throw new Error(`Tile buffer size mismatch: expected ${expected} bytes per channel pair`);
          }

          const manifestPath = path.join(surfaceDir, 'manifest.json');
          const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
          const tile = manifest.tiles.find((t) => t.x === x && t.z === z);
          if (!tile) throw new Error(`No manifest entry for surface tile ${x},${z}`);

          const uniformIndex = scanUniform(idRG, blendRG);
          if (uniformIndex !== null) {
            // Painted back to uniform (task 39 Part C) — delete the files if
            // they existed, and shrink the manifest entry back to
            // manifest-only, so the repo doesn't accumulate 512² PNGs of one
            // flat colour.
            await fs.rm(idPath, { force: true });
            await fs.rm(blendPath, { force: true });
            delete tile.files;
            tile.material = uniformIndex;
          } else {
            await fs.writeFile(idPath, encodePNG(texels, texels, toRGB(idRG, texels)));
            await fs.writeFile(blendPath, encodePNG(texels, texels, toRGB(blendRG, texels)));
            delete tile.material;
            tile.files = { id: idFile, blend: blendFile };
          }
          await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

          sendJson(res, 200, { ok: true, uniform: uniformIndex !== null });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
      });
    },
  };
}
