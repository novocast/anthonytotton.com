import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksum } from './terrain-checksum.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const terrainDir = path.join(root, 'public', 'terrain');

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

// Dev-only write path for the in-browser terrain sculpt tools (task 37).
// There is no dev-server write path today (the original bare vite.config.js)
// — this is it. Only ever registered when Vite runs as a dev server (see
// vite.config.js: `command === 'serve'`), so it never ships in a production
// build and never runs against `vite preview`'s static file server either.
export function terrainSavePlugin() {
  return {
    name: 'terrain-save',
    configureServer(server) {
      server.middlewares.use('/__terrain/save', async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'POST only' });
          return;
        }
        try {
          const { lod, x, z, samples, valuesBase64 } = await readJsonBody(req);
          if (![lod, x, z, samples].every(Number.isInteger) || lod < 0 || x < 0 || z < 0) {
            throw new Error('Invalid tile coordinates');
          }
          const file = `lod-${lod}-${x}-${z}.i16`;
          const filePath = path.join(terrainDir, file);
          // Reject anything outside public/terrain/ — belt-and-braces, since
          // the filename above is already built only from validated
          // non-negative integers and can't contain a path separator.
          if (path.dirname(filePath) !== terrainDir) {
            throw new Error('Refusing to write outside public/terrain/');
          }

          const buffer = Buffer.from(valuesBase64, 'base64');
          if (buffer.byteLength !== samples * samples * 2) {
            throw new Error(`Tile buffer size mismatch: got ${buffer.byteLength} bytes, expected ${samples * samples * 2}`);
          }

          const manifestPath = path.join(terrainDir, 'manifest.json');
          const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
          const level = manifest.levels.find((l) => l.lod === lod);
          const tile = level?.tiles.find((t) => t.x === x && t.z === z);
          if (!tile) throw new Error(`No manifest entry for lod ${lod} tile ${x},${z}`);

          // Write the tile, then patch just its manifest entry — saving one
          // stroke's 1-4 tiles never touches the other ~80, so `git diff`
          // stays readable.
          await fs.writeFile(filePath, buffer);
          tile.bytes = buffer.byteLength;
          tile.sha256 = checksum(buffer);
          await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

          sendJson(res, 200, { ok: true, file, sha256: tile.sha256 });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
        }
      });
    },
  };
}
