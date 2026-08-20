import crypto from 'node:crypto';

// Shared by bake-terrain.mjs and the dev-only terrain save endpoint
// (scripts/terrain-save-plugin.mjs, task 37) so a hand-sculpted tile's
// checksum is computed exactly the same way as a baked one — npm run
// check-terrain doesn't care which path wrote a tile, only that
// manifest.json's sha256 matches the bytes actually on disk.
export function checksum(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
