import * as THREE from 'three';
import { collectBoundaries, isFarmland } from './parcels.js';
import {
  getGroundHeight,
  riverDistance,
  riverHalfWidth,
  quayWeight,
  onCrossingCorridor,
} from './terrain.js';
import { distanceToNetwork, getPlacedBuildings, getRoadNetwork, roadHeightAt, styleFor } from './roads.js';
import { createBucketGrid } from './buckets.js';
import {
  createArmcoTexture,
  createDryStoneTexture,
  createHedgeTexture,
  createRailingTexture,
} from './textures.js';
import { applyCloudShadow } from './cloudshadow.js';

const HEDGE_HEIGHT = 1.15;
const HEDGE_WIDTH = 1.9;
const HEDGE_STEP = 4;
const WALL_HEIGHT = 1.05;
const WALL_THICK = 0.55;
const WALL_STEP = 3;
const RAIL_STEP = 3.2;
let armcoTextures = null;
let railingTexture = null;
let hedgeTexture = null;

function hash2(x, z, salt = 0) {
  const value = Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

function boundaryTypeOf(edge, heightAt) {
  const mx = (edge.a[0] + edge.b[0]) / 2;
  const mz = (edge.a[1] + edge.b[1]) / 2;
  const wallish = Math.max(0, Math.min(1, (heightAt(mx, mz) - 45) / 55));
  const random = hash2(Math.round(mx), Math.round(mz), 23);
  if (random < wallish) return 'wall';
  if (random > 0.93) return 'fence';
  return 'hedge';
}

function clearSpans(a, b, isClear, step = 2, minRun = 8) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const spans = [];
  let runStart = null;
  for (let distance = 0; distance <= length; distance += step) {
    const t = length ? distance / length : 0;
    const x = a[0] + (b[0] - a[0]) * t;
    const z = a[1] + (b[1] - a[1]) * t;
    if (isClear(x, z)) {
      if (runStart === null) runStart = distance;
    } else if (runStart !== null) {
      if (distance - runStart >= minRun) spans.push([runStart, distance - step]);
      runStart = null;
    }
  }
  if (runStart !== null && length - runStart >= minRun) spans.push([runStart, length]);
  return spans;
}

function subEdge(a, b, d0, d1) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / length;
  const uz = (b[1] - a[1]) / length;
  return {
    a: [a[0] + ux * d0, a[1] + uz * d0],
    b: [a[0] + ux * d1, a[1] + uz * d1],
  };
}

function addQuad(indices, first, second, third, fourth) {
  indices.push(first, second, third, first, third, fourth);
}

function appendHedgeEdge(target, edge, heightAt) {
  const [ax, az] = edge.a;
  const [bx, bz] = edge.b;
  const length = Math.hypot(bx - ax, bz - az);
  const count = Math.max(2, Math.ceil(length / HEDGE_STEP));
  const tx = (bx - ax) / length;
  const tz = (bz - az) / length;
  const nx = -tz;
  const nz = tx;
  const start = target.positions.length / 3;
  const sections = [];

  for (let s = 0; s <= count; s++) {
    const t = s / count;
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    const ground = heightAt(x, z);
    const height = HEDGE_HEIGHT * (0.82 + 0.36 * hash2(Math.round(x / 4), Math.round(z / 4), 31));
    const gap = hash2(Math.round(x / 12), Math.round(z / 12), 37) > 0.965;
    const base = target.positions.length / 3;
    const push = (px, pz, y) => {
      target.positions.push(px, y, pz);
      target.uvs.push((length * t) / 2.5, y === ground ? 0 : 1);
    };
    push(x - nx * HEDGE_WIDTH / 2, z - nz * HEDGE_WIDTH / 2, ground);
    push(x - nx * HEDGE_WIDTH / 2, z - nz * HEDGE_WIDTH / 2, ground + height);
    push(x + nx * HEDGE_WIDTH / 2, z + nz * HEDGE_WIDTH / 2, ground);
    push(x + nx * HEDGE_WIDTH / 2, z + nz * HEDGE_WIDTH / 2, ground + height);
    push(x - tx * HEDGE_WIDTH / 2, z - tz * HEDGE_WIDTH / 2, ground);
    push(x - tx * HEDGE_WIDTH / 2, z - tz * HEDGE_WIDTH / 2, ground + height);
    push(x + tx * HEDGE_WIDTH / 2, z + tz * HEDGE_WIDTH / 2, ground);
    push(x + tx * HEDGE_WIDTH / 2, z + tz * HEDGE_WIDTH / 2, ground + height);
    sections.push({ base, gap });
  }

  for (let s = 1; s <= count; s++) {
    if (sections[s - 1].gap || sections[s].gap) continue;
    const a = sections[s - 1].base;
    const b = sections[s].base;
    addQuad(target.indices, a, b, b + 1, a + 1);
    addQuad(target.indices, a + 2, a + 3, b + 3, b + 2);
    addQuad(target.indices, a + 4, a + 5, b + 5, b + 4);
    addQuad(target.indices, a + 6, b + 6, b + 7, a + 7);
  }
}

function appendWallEdge(target, edge, heightAt) {
  const [ax, az] = edge.a;
  const [bx, bz] = edge.b;
  const length = Math.hypot(bx - ax, bz - az);
  const count = Math.max(2, Math.ceil(length / WALL_STEP));
  const tx = (bx - ax) / length;
  const tz = (bz - az) / length;
  const nx = -tz * WALL_THICK / 2;
  const nz = tx * WALL_THICK / 2;
  const sections = [];
  for (let s = 0; s <= count; s++) {
    const t = s / count;
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    const ground = heightAt(x, z);
    const top = ground + WALL_HEIGHT + (hash2(s, Math.round(length), 43) - 0.5) * 0.16;
    const base = target.positions.length / 3;
    target.positions.push(
      x - nx, ground, z - nz,
      x - nx, top, z - nz,
      x + nx, ground, z + nz,
      x + nx, top, z + nz,
    );
    target.uvs.push(0, 0, 0, length * t, 1, 0, 1, length * t);
    sections.push(base);
  }
  for (let s = 1; s <= count; s++) {
    const a = sections[s - 1];
    const b = sections[s];
    addQuad(target.indices, a + 1, b + 1, b + 3, a + 3);
    addQuad(target.indices, a, a + 2, b + 2, b);
    addQuad(target.indices, a + 1, a, b, b + 1);
    addQuad(target.indices, a + 3, b + 3, b + 2, a + 2);
  }
}

function buildGeometry(data, material, parent) {
  if (!data.indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
  geometry.setIndex(data.indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function polylineLength(polyline) {
  let length = 0;
  for (let i = 1; i < polyline.length; i++) length += Math.hypot(polyline[i][0] - polyline[i - 1][0], polyline[i][1] - polyline[i - 1][1]);
  return length;
}

function appendRailEdge(target, edge, heightAt, height, width = 0.12, step = RAIL_STEP, uvScale = 1) {
  const [ax, az] = edge.a;
  const [bx, bz] = edge.b;
  const length = Math.hypot(bx - ax, bz - az) || 1;
  const count = Math.max(1, Math.ceil(length / step));
  const tx = (bx - ax) / length;
  const tz = (bz - az) / length;
  const nx = -tz;
  const nz = tx;
  const data = { positions: [], uvs: [], indices: [] };
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    const y = heightAt(x, z) + height;
    const base = data.positions.length / 3;
    data.positions.push(x - nx * width, y - width, z - nz * width, x - nx * width, y + width, z - nz * width, x + nx * width, y - width, z + nz * width, x + nx * width, y + width, z + nz * width);
    data.uvs.push(t * length * uvScale, 0, t * length * uvScale, 1, t * length * uvScale, 0, t * length * uvScale, 1);
    if (i) {
      const previous = base - 4;
      addQuad(data.indices, previous + 1, base + 1, base + 3, previous + 3);
      addQuad(data.indices, previous, previous + 2, base + 2, base);
    }
  }
  target.positions.push(...data.positions);
  target.uvs.push(...data.uvs);
  target.indices.push(...data.indices.map((index) => index + (target.positions.length - data.positions.length) / 3));
}

function appendData(target, source) {
  const offset = target.positions.length / 3;
  target.positions.push(...source.positions);
  target.uvs.push(...source.uvs);
  target.indices.push(...source.indices.map((index) => index + offset));
}

function samplePolyline(polyline, spacing) {
  const samples = [];
  let carry = 0;
  for (let i = 1; i < polyline.length; i++) {
    const [ax, az] = polyline[i - 1];
    const [bx, bz] = polyline[i];
    const length = Math.hypot(bx - ax, bz - az) || 1;
    const dx = (bx - ax) / length;
    const dz = (bz - az) / length;
    for (let distance = spacing - carry; distance < length; distance += spacing) {
      samples.push({ x: ax + dx * distance, z: az + dz * distance, yaw: Math.atan2(dx, dz) });
    }
    carry = (carry + length) % spacing;
  }
  return samples;
}

function outsideBendSamples(polyline, spacing, side) {
  const samples = samplePolyline(polyline, spacing);
  return samples.filter((sample, index) => {
    const pointIndex = Math.min(polyline.length - 2, Math.round(index * spacing / Math.max(1, spacing)));
    const before = polyline[Math.max(0, pointIndex - 1)];
    const point = polyline[pointIndex];
    const after = polyline[Math.min(polyline.length - 1, pointIndex + 1)];
    const firstX = point[0] - before[0];
    const firstZ = point[1] - before[1];
    const secondX = after[0] - point[0];
    const secondZ = after[1] - point[1];
    const turn = firstX * secondZ - firstZ * secondX;
    return Math.abs(turn) < 0.001 || turn * side < 0;
  });
}

function addInstances(group, geometry, material, samples, heightAt, height, scale = [1, 1, 1], lean = false) {
  if (!samples.length) return;
  const mesh = new THREE.InstancedMesh(geometry, material, samples.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    dummy.position.set(sample.x, heightAt(sample.x, sample.z) + height, sample.z);
    dummy.rotation.set(lean ? (hash2(Math.round(sample.x), Math.round(sample.z), 71) - 0.5) * 0.18 : 0, 0, sample.yaw);
    dummy.scale.set(...scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  group.add(mesh);
}

function appendPolylineRail(target, polyline, heightAt, height, width) {
  for (let i = 1; i < polyline.length; i++) {
    appendRailEdge(target, { a: polyline[i - 1], b: polyline[i] }, heightAt, height, width);
  }
}

function appendBoundarySpan(target, span, type, heightAt) {
  for (let i = 1; i < span.length; i++) {
    const segment = { a: span[i - 1], b: span[i] };
    const part = { positions: [], uvs: [], indices: [] };
    if (type === 'hedge') appendHedgeEdge(part, segment, heightAt);
    else if (type === 'wall') appendWallEdge(part, segment, heightAt);
    else if (type === 'armco') {
      appendRailEdge(part, segment, heightAt, 0.55, 0.1, RAIL_STEP, 0.16);
      appendRailEdge(part, segment, heightAt, 0.78, 0.1, RAIL_STEP, 0.16);
    } else if (type === 'quayrail') {
      appendWallEdge(part, segment, heightAt);
      appendRailEdge(part, segment, heightAt, 1.15, 0.08);
      appendRailEdge(part, segment, heightAt, 1.8, 0.07);
    } else {
      appendRailEdge(part, segment, heightAt, 1.15, 0.07);
      appendRailEdge(part, segment, heightAt, 0.35, 0.06);
    }
    appendData(target, part);
  }
}

function appendRailingRibbon(target, polyline, heightAt) {
  const points = resamplePolyline(polyline, 1.2);
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    const prev = points[i - 1] || points[i];
    const next = points[i + 1] || points[i];
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const length = Math.hypot(dx, dz) || 1;
    const nx = -dz / length * 0.045;
    const nz = dx / length * 0.045;
    const ground = heightAt(x, z);
    const base = target.positions.length / 3;
    target.positions.push(
      x - nx, ground + 0.28, z - nz,
      x - nx, ground + 1.12, z - nz,
      x + nx, ground + 0.28, z + nz,
      x + nx, ground + 1.12, z + nz,
    );
    target.uvs.push(i * 0.94, 0, i * 0.94, 1, i * 0.94, 0, i * 0.94, 1);
    addQuad(target.indices, base + 1, base, base + 2, base + 3);
  }
}

/** Build a boundary ribbon along an arbitrary world-space polyline. */
export function buildBoundaryAlong(polyline, type, heightAt = getGroundHeight, opts = {}) {
  if (!polyline || polyline.length < 2) return null;
  const group = new THREE.Group();
  if (type === 'armco' && !armcoTextures) armcoTextures = createArmcoTexture();
  if (type === 'railing' && !railingTexture) railingTexture = createRailingTexture();
  const material = new THREE.MeshStandardMaterial({
    color: type === 'railing' ? 0x2e3238 : type === 'armco' ? 0x7d8587 : type === 'quayrail' ? 0x34383a : 0x5e5140,
    map: type === 'armco' ? armcoTextures.map : null,
    bumpMap: type === 'armco' ? armcoTextures.bumpMap : null,
    bumpScale: type === 'armco' ? 0.16 : 0,
    roughness: type === 'armco' ? 0.45 : 0.9,
    metalness: type === 'armco' || type === 'railing' || type === 'quayrail' ? 0.7 : 0,
    side: THREE.DoubleSide,
  });
  const data = { positions: [], uvs: [], indices: [] };
  appendBoundarySpan(data, polyline, type, heightAt);
  buildGeometry(data, material, group);
  const detailMaterial = new THREE.MeshStandardMaterial({
    color: type === 'armco' ? 0x687174 : 0x24282c,
    roughness: type === 'armco' ? 0.45 : 0.7,
    metalness: 0.7,
  });
  if (opts.wire) {
    const wireData = { positions: [], uvs: [], indices: [] };
    appendPolylineRail(wireData, polyline, heightAt, 1.7, 0.018);
    appendPolylineRail(wireData, polyline, heightAt, 1.95, 0.018);
    buildGeometry(wireData, detailMaterial, group);
  }
  if (type === 'railing') {
    const bars = { positions: [], uvs: [], indices: [] };
    const ribbonMaterial = new THREE.MeshStandardMaterial({
      color: 0x2e3238,
      map: railingTexture,
      alphaTest: 0.45,
      roughness: 0.9,
      metalness: 0.7,
      side: THREE.DoubleSide,
    });
    appendRailingRibbon(bars, polyline, heightAt);
    buildGeometry(bars, ribbonMaterial, group);
  }
  const samples = samplePolyline(polyline, opts.postSpacing || 2.6);
  if (opts.posts) {
    addInstances(group, new THREE.CylinderGeometry(0.07, 0.09, 1.35, 6), new THREE.MeshStandardMaterial({ color: opts.postColor || 0x5a3825, roughness: 0.95, metalness: opts.postColor ? 0.7 : 0 }), samples, heightAt, 0.68, [1, 1, 1], !opts.postColor);
  }
  if (opts.markers) {
    const markerSamples = outsideBendSamples(polyline, 40, opts.side || 1);
    addInstances(group, new THREE.BoxGeometry(0.14, 1.2, 0.12), new THREE.MeshStandardMaterial({ color: 0xf0e8d4, roughness: 0.8 }), markerSamples, heightAt, 0.6, [1, 1, 1]);
    addInstances(group, new THREE.BoxGeometry(0.15, 0.12, 0.13), new THREE.MeshStandardMaterial({ color: 0xb92c2c, roughness: 0.75 }), markerSamples, heightAt, 0.88, [1, 1, 1]);
  }
  if (opts.bollards) {
    addInstances(group, new THREE.CylinderGeometry(0.18, 0.22, 0.85, 8), new THREE.MeshStandardMaterial({ color: 0x303337, roughness: 0.7, metalness: 0.5 }), samplePolyline(polyline, 14), heightAt, 0.42, [1, 1, 1]);
  }
  return group;
}

function offsetPolyline(points, offset) {
  return points.map(([x, z], index) => {
    const prev = points[index - 1] || points[index];
    const next = points[index + 1] || points[index];
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const length = Math.hypot(dx, dz) || 1;
    return [x - dz / length * offset, z + dx / length * offset];
  });
}

function resamplePolyline(points, spacing = 6) {
  const output = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const length = Math.hypot(bx - ax, bz - az);
    const count = Math.max(1, Math.ceil(length / spacing));
    for (let step = 1; step <= count; step++) {
      const t = step / count;
      output.push([ax + (bx - ax) * t, az + (bz - az) * t]);
    }
  }
  return output;
}

function distanceToSegment(x, z, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const lengthSq = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / lengthSq));
  return Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t));
}

function junctionRadius(junction) {
  let widest = 0;
  for (const index of junction.roads || []) widest = Math.max(widest, getRoadNetwork().roads[index]?.width || 0);
  return widest / 2 + 6;
}

function nearBuilding(x, z, buildings) {
  return buildings.some((building) => Math.hypot(x - building.x, z - building.z) < Math.max(building.w, building.d) / 2 + 3);
}

function roadBoundarySpans(road, side, offset, buildings) {
  const line = resamplePolyline(offsetPolyline(road.points, side * offset));
  const junctions = getRoadNetwork().junctions || [];
  const spans = [];
  let run = [];
  let travelled = 0;
  let nextGap = 64 + hash2(road.points[0][0], road.points[0][1], side + 91) * 76;
  let gapEnd = -1;
  for (let i = 0; i < line.length; i++) {
    const point = line[i];
    if (i) travelled += Math.hypot(point[0] - line[i - 1][0], point[1] - line[i - 1][1]);
    if (travelled >= nextGap) {
      gapEnd = travelled + 5;
      nextGap += 64 + hash2(Math.round(travelled), road.points[0][0], side + 97) * 76;
    }
    const junction = junctions.some((j) => distanceToSegment(j.x, j.z, line[i - 1] || point, point) < junctionRadius(j));
    const clear = !onCrossingCorridor(point[0], point[1]) &&
      riverDistance(point[0], point[1]) > riverHalfWidth(point[0]) + 5 &&
      quayWeight(point[0], point[1]) < 0.25 &&
      !junction &&
      travelled > gapEnd &&
      !(styleFor(road).frontages && nearBuilding(point[0], point[1], buildings));
    if (clear) run.push(point);
    else if (run.length > 1) { spans.push(run); run = []; }
  }
  if (run.length > 1) spans.push(run);
  return spans;
}

function corridorMaterial(type) {
  if (type === 'armco' && !armcoTextures) armcoTextures = createArmcoTexture();
  if (type === 'hedge' && !hedgeTexture) hedgeTexture = createHedgeTexture();
  const mat = new THREE.MeshStandardMaterial({
    color: type === 'hedge' ? 0xffffff : type === 'armco' ? 0x7d8587 : type === 'quayrail' ? 0x34383a : type === 'railing' ? 0x2e3238 : 0x5e5140,
    map: type === 'hedge' ? hedgeTexture : type === 'armco' ? armcoTextures.map : null,
    bumpMap: type === 'armco' ? armcoTextures.bumpMap : null,
    bumpScale: type === 'armco' ? 0.16 : 0,
    roughness: type === 'armco' ? 0.45 : 0.9,
    metalness: type === 'armco' || type === 'railing' || type === 'quayrail' ? 0.7 : 0,
    alphaTest: type === 'hedge' ? 0.35 : 0,
    side: THREE.DoubleSide,
  });
  // Task 26: these are the roadside hedge/wall/armco/railing/quayrail ribbon
  // meshes — plain (non-instanced) BufferGeometry built with absolute world
  // XZ baked into the vertices, so modelMatrix * transformed is valid, and
  // they're short enough (~1-1.2m) that the "vertical face samples a
  // constant" objection that excludes buildings doesn't really bite. Called
  // once per bucket per type, so like roads.js this produces several
  // materials sharing one cache key — acceptable per the task 26 spec.
  applyCloudShadow(mat);
  return mat;
}

function buildRoadCorridorBucket(items) {
  const group = new THREE.Group();
  const dataByType = new Map();
  const bars = { positions: [], uvs: [], indices: [] };
  const wireData = { positions: [], uvs: [], indices: [] };
  const posts = new Map();
  const markerSamples = [];
  const bollardSamples = [];

  for (const item of items) {
    if (!dataByType.has(item.type)) dataByType.set(item.type, { positions: [], uvs: [], indices: [] });
    appendBoundarySpan(dataByType.get(item.type), item.span, item.type, item.heightAt);
    if (item.type === 'railing') appendRailingRibbon(bars, item.span, item.heightAt);
    if (item.wire) appendPolylineRail(wireData, item.span, item.heightAt, 1.7, 0.018);

    if (item.posts) {
      const key = item.postColor ? 'metal' : 'wood';
      if (!posts.has(key)) posts.set(key, { samples: [], heightAt: item.heightAt });
      posts.get(key).samples.push(...samplePolyline(item.span, item.postSpacing || 2.6));
    }
    if (item.markers) markerSamples.push(...outsideBendSamples(item.span, 40, item.side || 1));
    if (item.bollards) bollardSamples.push(...samplePolyline(item.span, 14));
  }

  for (const [type, data] of dataByType) buildGeometry(data, corridorMaterial(type), group);
  if (bars.indices.length) {
    if (!railingTexture) railingTexture = createRailingTexture();
    buildGeometry(bars, new THREE.MeshStandardMaterial({
      color: 0x2e3238,
      map: railingTexture,
      alphaTest: 0.45,
      roughness: 0.9,
      metalness: 0.7,
      side: THREE.DoubleSide,
    }), group);
  }
  if (wireData.indices.length) {
    buildGeometry(wireData, new THREE.MeshStandardMaterial({
      color: 0x24282c,
      roughness: 0.7,
      metalness: 0.7,
    }), group);
  }
  for (const [key, batch] of posts) {
    addInstances(
      group,
      new THREE.CylinderGeometry(0.07, 0.09, 1.35, 6),
      new THREE.MeshStandardMaterial({
        color: key === 'metal' ? 0x4b5153 : 0x5a3825,
        roughness: 0.95,
        metalness: key === 'metal' ? 0.7 : 0,
      }),
      batch.samples,
      batch.heightAt,
      0.68,
      [1, 1, 1],
      key === 'wood',
    );
  }
  if (markerSamples.length) {
    addInstances(group, new THREE.BoxGeometry(0.14, 1.2, 0.12), new THREE.MeshStandardMaterial({ color: 0xf0e8d4, roughness: 0.8 }), markerSamples, getGroundHeight, 0.6);
    addInstances(group, new THREE.BoxGeometry(0.15, 0.12, 0.13), new THREE.MeshStandardMaterial({ color: 0xb92c2c, roughness: 0.75 }), markerSamples, getGroundHeight, 0.88);
  }
  if (bollardSamples.length) {
    addInstances(group, new THREE.CylinderGeometry(0.18, 0.22, 0.85, 8), new THREE.MeshStandardMaterial({ color: 0x303337, roughness: 0.7, metalness: 0.5 }), bollardSamples, getGroundHeight, 0.42);
  }
  return group;
}

export function createRoadCorridors(parent, heightAt = getGroundHeight) {
  const grid = createBucketGrid();
  const buildings = getPlacedBuildings();
  let emitted = 0;
  for (const road of getRoadNetwork().roads) {
    const style = styleFor(road);
    if (!style.boundary) continue;
    const offset = road.width / 2 + style.offset;
    const sides = style.boundary === 'quayrail'
      ? [riverFacingSide(road, offset)]
      : [1, -1];
    for (const side of sides) {
      for (const span of roadBoundarySpans(road, side, offset, buildings)) {
        const midpoint = span[Math.floor(span.length / 2)];
        grid.add(midpoint[0], midpoint[1], {
          span,
          type: style.boundary,
          heightAt: roadHeightAt(road),
          posts: road.type === 'country_road' || road.class === 'lane' || road.class === 'ridge' || road.class === 'arterial',
          postColor: road.class === 'arterial' || road.type === 'bridge_road' ? 0x4b5153 : null,
          wire: road.type === 'country_road' || road.type === 'ridge_road',
          markers: road.type === 'country_road' || road.type === 'arterial',
          bollards: style.boundary === 'quayrail',
          side,
        });
        emitted += polylineLength(span);
      }
    }
  }
  grid.build(parent, (items) => {
    return buildRoadCorridorBucket(items);
  });
  console.info(`Road corridors: ${Math.round(emitted)}m emitted`);
  return grid;
}

function riverFacingSide(road, offset) {
  const center = road.points[Math.floor(road.points.length / 2)];
  const left = offsetPolyline([center, road.points[Math.min(road.points.length - 1, Math.floor(road.points.length / 2) + 1)]], offset)[0];
  const right = offsetPolyline([center, road.points[Math.min(road.points.length - 1, Math.floor(road.points.length / 2) + 1)]], -offset)[0];
  return riverDistance(left[0], left[1]) < riverDistance(right[0], right[1]) ? 1 : -1;
}

export function createBoundaries(parent, bounds, heightAt = getGroundHeight) {
  const hedgeData = new Map();
  const wallData = new Map();
  const hedgeGrid = createBucketGrid();
  const wallGrid = createBucketGrid();
  const clear = (x, z) => (
    distanceToNetwork(x, z) > 3.5 &&
    riverDistance(x, z) > riverHalfWidth(x) + 4 &&
    quayWeight(x, z) < 0.2 &&
    !onCrossingCorridor(x, z) &&
    isFarmland(x, z)
  );
  const stats = collectBoundaries(bounds);
  let emittedLength = 0;

  for (const edge of stats.edges) {
    const type = boundaryTypeOf(edge, heightAt);
    if (type === 'fence') continue;
    for (const [d0, d1] of clearSpans(edge.a, edge.b, clear)) {
      const span = subEdge(edge.a, edge.b, d0, d1);
      const midpointX = (span.a[0] + span.b[0]) / 2;
      const midpointZ = (span.a[1] + span.b[1]) / 2;
      const data = type === 'wall' ? wallData : hedgeData;
      const key = `${Math.floor(midpointX / 200)},${Math.floor(midpointZ / 200)}`;
      if (!data.has(key)) data.set(key, []);
      data.get(key).push(span);
      (type === 'wall' ? wallGrid : hedgeGrid).add(midpointX, midpointZ, span);
      emittedLength += d1 - d0;
    }
  }

  const hedgeTextures = [createHedgeTexture(), createHedgeTexture(true)];
  const hedgeMaterials = hedgeTextures.map((map) => new THREE.MeshStandardMaterial({
    map, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.95,
  }));
  const stone = createDryStoneTexture();
  const wallMaterial = new THREE.MeshStandardMaterial({
    map: stone.map, bumpMap: stone.bumpMap, bumpScale: 0.12, roughness: 0.95,
  });
  // Task 26: farmland field-boundary hedges/walls. Each is a single shared
  // material instance (unlike corridorMaterial's per-bucket duplication) used
  // by plain, non-instanced meshes with absolute world XZ baked into the
  // geometry, so this is the cleanest boundaries.js case to patch. Skipped
  // entirely: everything built via addInstances (posts, verge markers,
  // bollards) — those are InstancedMesh, and modelMatrix * transformed does
  // NOT include the per-instance transform, so every instance in the mesh
  // would get an identical (and likely wrong) shadow value. Also skipped:
  // the thin railing-bar/wire ironwork ribbons in buildRoadCorridorBucket —
  // technically patchable (non-instanced), but the visual payoff on a few
  // centimetres of ironwork is nil next to the added compile surface.
  hedgeMaterials.forEach(applyCloudShadow);
  applyCloudShadow(wallMaterial);

  hedgeGrid.build(parent, (items) => {
    const data = { positions: [], uvs: [], indices: [] };
    for (const span of items) appendHedgeEdge(data, span, heightAt);
    const group = new THREE.Group();
    buildGeometry(data, hedgeMaterials[hash2(items[0].a[0], items[0].a[1]) > 0.5 ? 1 : 0], group);
    return group;
  });
  wallGrid.build(parent, (items) => {
    const data = { positions: [], uvs: [], indices: [] };
    for (const span of items) appendWallEdge(data, span, heightAt);
    const group = new THREE.Group();
    buildGeometry(data, wallMaterial, group);
    return group;
  });

  console.info(`Boundaries: ${stats.edges.length} edges, ${Math.round(stats.perimeter)}m perimeter, ${Math.round(emittedLength)}m clear emitted`);
  return { hedgeGrid, wallGrid, emittedLength };
}
