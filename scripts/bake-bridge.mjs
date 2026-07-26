#!/usr/bin/env node
/**
 * bake-bridge.mjs — crop the raw Tyne Bridge export down to the arch + towers.
 *
 * The 3D-Warehouse model (models/tynebridge.raw.glb) is a low-poly through-arch
 * bridge, but it ships with ~256 units of dead-straight approach viaduct off
 * EACH end of the arch (the whole thing is 512 units long in Z). In our world
 * the crossing corridor is only ~150 units, so those approaches would run right
 * across the map. This tool keeps only the central span — the steel arch, the
 * two bank towers, and a short deck stub past each tower — and drops the rest,
 * so the scene's own roads/terrain can take over at the abutments.
 *
 * It works directly on the GLB (zero deps): the model is a single mesh whose
 * primitives share one vertex pool, so cropping is purely a matter of rewriting
 * each primitive's index buffer to drop triangles whose centre falls outside the
 * keep-range. Vertices are left in place (a few unreferenced ones cost nothing),
 * which sidesteps any index-remapping bugs. The kept indices are appended as
 * fresh buffer views; the orphaned originals stay in the blob, harmless.
 *
 * Keep-range is in the model's own local Z (before the app scales/positions it):
 * the arch spans z≈[-94,102] and the towers sit at its ends, so ±KEEP_Z with a
 * margin keeps both towers plus a deck stub to hide the transition.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SRC = resolve(ROOT, 'models/tynebridge.raw.glb');
const OUT = resolve(ROOT, 'public/models/tynebridge.glb');

// Half-length (local Z) of the span to keep, each side of the model origin.
// Towers sit near ±100; keep a little past them for a clean deck stub.
const KEEP_Z = 122;

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

// ── Parse the GLB container into { json, bin } ────────────────────────────────
function parseGLB(buf) {
  if (buf.readUInt32LE(0) !== GLB_MAGIC) throw new Error('not a GLB');
  const total = buf.readUInt32LE(8);
  let off = 12;
  let json = null;
  let bin = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (type === CHUNK_BIN) bin = Buffer.from(data);
    off += 8 + len;
  }
  if (!json || !bin) throw new Error('missing JSON or BIN chunk');
  return { json, bin };
}

// Component byte sizes for the accessor types we touch.
const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

// Read an accessor's raw elements as a flat number array (respecting stride).
function readAccessor(json, bin, index) {
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const compBytes = COMP_BYTES[acc.componentType];
  const numComp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const base = (view.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = view.byteStride || compBytes * numComp;
  const out = new Array(acc.count * numComp);
  for (let i = 0; i < acc.count; i++) {
    const el = base + i * stride;
    for (let c = 0; c < numComp; c++) {
      const p = el + c * compBytes;
      let v;
      switch (acc.componentType) {
        case 5120: v = bin.readInt8(p); break;
        case 5121: v = bin.readUInt8(p); break;
        case 5122: v = bin.readInt16LE(p); break;
        case 5123: v = bin.readUInt16LE(p); break;
        case 5125: v = bin.readUInt32LE(p); break;
        case 5126: v = bin.readFloatLE(p); break;
        default: throw new Error('unhandled componentType ' + acc.componentType);
      }
      out[i * numComp + c] = v;
    }
  }
  return out;
}

const align4 = (n) => (n + 3) & ~3;

// ── Crop: work out the kept index list for every index accessor ───────────────
// This model packs ALL primitives' indices into ONE shared buffer view, each
// accessor addressing its slice by byteOffset. So we can't replace the view per
// accessor — we rebuild each shared view as a fresh concatenation of the cropped
// slices, reassigning every accessor's byteOffset within it.
const { json, bin } = parseGLB(readFileSync(SRC));

// bufferView index -> [{ acc, kept:[...] }] in accessor order.
const cropsByView = new Map();
let keptTris = 0;
let droppedTris = 0;

for (const mesh of json.meshes) {
  for (const prim of mesh.primitives) {
    if (prim.indices == null || prim.attributes.POSITION == null) continue;
    const acc = json.accessors[prim.indices];
    const indices = readAccessor(json, bin, prim.indices);
    const pos = readAccessor(json, bin, prim.attributes.POSITION);

    const kept = [];
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      // Drop the whole triangle if ANY vertex reaches past the keep-range: the
      // approach decks are long quads that would survive a centroid test while
      // still stretching to the model's far ends.
      const za = pos[a * 3 + 2], zb = pos[b * 3 + 2], zc = pos[c * 3 + 2];
      if (Math.max(za, zb, zc) > KEEP_Z || Math.min(za, zb, zc) < -KEEP_Z) {
        droppedTris++;
        continue;
      }
      kept.push(a, b, c);
      keptTris++;
    }

    if (!cropsByView.has(acc.bufferView)) cropsByView.set(acc.bufferView, []);
    cropsByView.get(acc.bufferView).push({ acc, kept });
  }
}

// Rebuild each shared index view; every index here is uint16 (this model's
// vertex pool is ~22k, well under 65536), so the component type is unchanged.
const replacement = new Map();
for (const [bvIndex, crops] of cropsByView) {
  let total = 0;
  for (const c of crops) total += c.kept.length * 2;
  const buf = Buffer.alloc(total);
  let off = 0;
  for (const { acc, kept } of crops) {
    acc.byteOffset = off;
    acc.componentType = 5123; // UNSIGNED_SHORT (unchanged)
    acc.count = kept.length;
    delete acc.min;
    delete acc.max;
    for (let i = 0; i < kept.length; i++) buf.writeUInt16LE(kept[i], off + i * 2);
    off += kept.length * 2;
  }
  replacement.set(bvIndex, buf);
}

// ── Repack the BIN: copy every buffer view in order, swapping cropped index
//    views for their smaller replacements, so nothing is orphaned. ────────────
const parts = [];
let cursor = 0;
for (let i = 0; i < json.bufferViews.length; i++) {
  const bv = json.bufferViews[i];
  const src = replacement.get(i);
  const bytes = src || bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  const pad = align4(cursor) - cursor;
  if (pad) { parts.push(Buffer.alloc(pad)); cursor += pad; }
  bv.byteOffset = cursor;
  bv.byteLength = bytes.length;
  parts.push(Buffer.from(bytes));
  cursor += bytes.length;
}

let newBin = Buffer.concat(parts);
// GLB chunks must be 4-byte aligned; pad the BIN with zeros.
if (newBin.length % 4 !== 0) {
  newBin = Buffer.concat([newBin, Buffer.alloc(4 - (newBin.length % 4))]);
}
json.buffers[0].byteLength = newBin.length;

// ── Write the GLB back out ────────────────────────────────────────────────────
const jsonStr = JSON.stringify(json);
let jsonBuf = Buffer.from(jsonStr, 'utf8');
if (jsonBuf.length % 4 !== 0) {
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(4 - (jsonBuf.length % 4), 0x20)]); // pad with spaces
}

const header = Buffer.alloc(12);
header.writeUInt32LE(GLB_MAGIC, 0);
header.writeUInt32LE(2, 4); // version
const totalLen = 12 + 8 + jsonBuf.length + 8 + newBin.length;
header.writeUInt32LE(totalLen, 8);

const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonBuf.length, 0);
jsonHeader.writeUInt32LE(CHUNK_JSON, 4);

const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(newBin.length, 0);
binHeader.writeUInt32LE(CHUNK_BIN, 4);

writeFileSync(OUT, Buffer.concat([header, jsonHeader, jsonBuf, binHeader, newBin]));

console.log(
  `bake-bridge: kept ${keptTris} tris, dropped ${droppedTris} ` +
  `(|z| <= ${KEEP_Z}) -> ${OUT.replace(ROOT + '\\', '').replace(ROOT + '/', '')} ` +
  `(${(totalLen / 1024).toFixed(0)} KB)`
);
