/**
 * Shading shared by both shader suites for the fine architectural volumes (`ENTITY_FLAG_ARCHITECTURAL`):
 * house fronts in 1/15 m cells and lamps in 1/25 m cells. The volumes are static and world aligned, so
 * their pixels are shaded on the 20 cm world lattice. They write their own normal-alpha band, which
 * tells the lighting passes that these are fine-celled architecture and not moving entities.
 */
import { f } from './shader_constants';
import { ENTITY_MASK_WORDS } from './entity_bins';
import { VOXEL_SIZE_M } from '../../shared/v4_protocol';

/** G-buffer vertex kind, after world, entity, foreground, debris, water, wire and foliage (0 to 6). */
export const ARCHITECTURAL_KIND = 7;
/** Start of the normal-alpha band. As in the other bands, the 16 values from here hold the emission. */
export const ARCHITECTURAL_ALPHA = 32;
/** Edge of a house front cell. A window pane is one cell deep. */
export const FACADE_CELL_M = VOXEL_SIZE_M / 3;
/** Sun ray offset from a fine surface. Depth precision adds a share of the view distance. */
export const ARCHITECTURAL_SUN_BIAS_M = 0.012;
/** Width of a mortar joint between facade bricks. */
const MORTAR_WIDTH_M = 0.009;

/** Shared surface tests for the geometry and deferred lighting passes. */
export const ARCHITECTURAL_SURFACE_WGSL = /* wgsl */ `
fn isArchitecturalSurface(alpha: f32) -> bool {
  return alpha >= ${f(ARCHITECTURAL_ALPHA)} && alpha < ${f(ARCHITECTURAL_ALPHA + 16)};
}
// Accept a little deviation from 45 degrees for the surface relief.
fn onDiagonalPlane(n: vec3<f32>) -> bool {
  let a = abs(n);
  return a.y < 0.5 && min(a.x, a.z) > 0.5 * max(a.x, a.z);
}
// Face id (+x, -x, +y, -y, +z, -z) of the world axis closest to n.
fn dominantFaceId(n: vec3<f32>) -> u32 {
  let a = abs(n);
  if (a.x >= a.y && a.x >= a.z) { return select(1u, 0u, n.x > 0.0); }
  if (a.y >= a.z) { return select(3u, 2u, n.y > 0.0); }
  return select(5u, 4u, n.z > 0.0);
}
`;

export const ARCHITECTURAL_SURFACE_GLSL = /* glsl */ `
bool isArchitecturalSurface(float alpha) {
  return alpha >= ${f(ARCHITECTURAL_ALPHA)} && alpha < ${f(ARCHITECTURAL_ALPHA + 16)};
}
bool onDiagonalPlane(vec3 n) {
  vec3 a = abs(n);
  return a.y < 0.5 && min(a.x, a.z) > 0.5 * max(a.x, a.z);
}
uint dominantFaceId(vec3 n) {
  vec3 a = abs(n);
  if (a.x >= a.y && a.x >= a.z) return n.x > 0.0 ? 0u : 1u;
  if (a.y >= a.z) return n.y > 0.0 ? 2u : 3u;
  return n.z > 0.0 ? 4u : 5u;
}
`;

/**
 * Declares `paintFinish` and `masonryJoint` with `MORTAR_ALBEDO`. Requires `valueNoise3`,
 * `materialSample` and `ORIGIN`. Board laps and brick courses are modelled in the facade cells, so
 * neither function draws boards; `masonryJoint` only adds the mortar between the modelled bricks.
 */
export const FACADE_FINISH_WGSL = /* wgsl */ `
struct PaintFinish { tint: vec3<f32>, roughness: f32, relief: vec2<f32> }
// Exterior paint on wood trim and siding. \`p\` is in world metres and \`pixel\` the footprint in
// metres, so every line fades to its mean before it can shimmer. \`relief\` is a slope for faceRelief.
fn paintFinish(p: vec3<f32>, axis: u32, trim: bool, roughness: f32, pixel: f32) -> PaintFinish {
  let along = select(p.x, p.z, axis == 0u);
  let upright = axis != 1u;
  // Broad sun fading, and faint rain streaks on upright faces.
  let fade = valueNoise3(p * vec3<f32>(1.3, 0.8, 1.3));
  let streak = smoothstep(0.58, 0.84, valueNoise3(vec3<f32>(along * 11.0, p.y * 0.9, 17.0)))
    * clamp(1.5 - pixel * 30.0, 0.0, 1.0) * select(0.0, 1.0, upright);
  var finish: PaintFinish;
  finish.tint = vec3<f32>((0.94 + 0.12 * fade) * (1.0 - 0.08 * streak));
  // Satin trim and eggshell siding: a soft solar highlight that the weathering breaks up.
  finish.roughness = mix(select(0.58, 0.42, trim), roughness, 0.25) + 0.10 * (0.5 - fade) + 0.14 * streak;
  finish.relief = vec2<f32>(0.0);
  if (trim) {
    finish.tint *= vec3<f32>(0.91, 0.87, 0.79);
  } else if (upright) {
    // The mean of the 20 cm siding shading, so side walls and fronts agree in tone.
    finish.tint *= 0.88;
  }
  // Brush grain resolves within a few metres.
  let close = clamp(1.25 - pixel * 90.0, 0.0, 1.0);
  if (close > 0.0) {
    let coord = select(p.xz, vec2<f32>(along, -p.y), upright);
    let brush = materialSample(coord + 0.37, 0.43, 2, pixel);
    finish.tint *= 1.0 + (brush.r - 0.5) * 0.18 * close;
    finish.relief += (brush.gb - 0.502) * 0.55 * close;
  }
  return finish;
}

const MORTAR_ALBEDO = vec3<f32>(0.27, 0.235, 0.19);
struct MasonryJoint { coverage: f32, tone: f32, relief: vec2<f32> }
// Share of a pixel footprint covered by a joint \`offset\` metres away, tending to the mean.
fn jointCoverage(offset: f32, period: f32, pixel: f32) -> f32 {
  let halfWidth = ${f(MORTAR_WIDTH_M / 2)};
  let footprint = max(pixel, 0.0005);
  let covered = max(0.0, min(offset + 0.5 * footprint, halfWidth) - max(offset - 0.5 * footprint, -halfWidth)) / footprint;
  return mix(${f(MORTAR_WIDTH_M)} / period, covered, clamp(2.0 - 3.0 * pixel / period, 0.0, 1.0));
}
// Slope into a recessed joint from either side of it.
fn jointSlope(offset: f32) -> f32 {
  return -clamp(offset / ${f(MORTAR_WIDTH_M)}, -1.0, 1.0) * (1.0 - smoothstep(${f(MORTAR_WIDTH_M / 2)}, ${f(1.5 * MORTAR_WIDTH_M)}, abs(offset)));
}
// The facade bond: one-cell courses of three-cell stretchers, odd courses shifted by two cells. The
// builder varies brick colour on the same lattice. Head joints show on faces along the frontage.
fn masonryJoint(p: vec3<f32>, axis: u32, pixel: f32) -> MasonryJoint {
  var joint: MasonryJoint;
  joint.coverage = 0.0;
  joint.tone = 1.0;
  joint.relief = vec2<f32>(0.0);
  if (axis == 1u) { return joint; }
  let resolved = clamp(1.6 - pixel * 30.0, 0.0, 1.0);
  let row = (p.y - ORIGIN.y) / ${f(FACADE_CELL_M)};
  let course = floor(row);
  let bed = (fract(row + 0.5) - 0.5) * ${f(FACADE_CELL_M)};
  joint.coverage = jointCoverage(bed, ${f(FACADE_CELL_M)}, pixel);
  joint.relief.y = 0.5 * jointSlope(bed) * resolved;
  if (axis == 0u) {
    let shift = select(0.0, 2.0, (u32(course) & 1u) == 1u);
    let run = ((p.z - ORIGIN.z) / ${f(FACADE_CELL_M)} - shift) / 3.0;
    let head = (fract(run + 0.5) - 0.5) * ${f(VOXEL_SIZE_M)};
    joint.coverage = 1.0 - (1.0 - joint.coverage) * (1.0 - jointCoverage(head, ${f(VOXEL_SIZE_M)}, pixel));
    joint.relief.x = 0.5 * jointSlope(head) * resolved;
    joint.tone = 1.0 + (valueNoise3(vec3<f32>(floor(run) * 0.73, course * 0.61, 9.0)) - 0.5) * 0.3 * resolved;
  }
  return joint;
}
`;

export const FACADE_FINISH_GLSL = /* glsl */ `
struct PaintFinish { vec3 tint; float roughness; vec2 relief; };
PaintFinish paintFinish(vec3 p, uint axis, bool trim, float roughness, float pixel) {
  float along = axis == 0u ? p.z : p.x;
  bool upright = axis != 1u;
  float fade = valueNoise3(p * vec3(1.3, 0.8, 1.3));
  float streak = smoothstep(0.58, 0.84, valueNoise3(vec3(along * 11.0, p.y * 0.9, 17.0)))
    * clamp(1.5 - pixel * 30.0, 0.0, 1.0) * (upright ? 1.0 : 0.0);
  PaintFinish finish;
  finish.tint = vec3((0.94 + 0.12 * fade) * (1.0 - 0.08 * streak));
  finish.roughness = mix(trim ? 0.42 : 0.58, roughness, 0.25) + 0.10 * (0.5 - fade) + 0.14 * streak;
  finish.relief = vec2(0.0);
  if (trim) {
    finish.tint *= vec3(0.91, 0.87, 0.79);
  } else if (upright) {
    finish.tint *= 0.88;
  }
  float close = clamp(1.25 - pixel * 90.0, 0.0, 1.0);
  if (close > 0.0) {
    vec2 coord = upright ? vec2(along, -p.y) : p.xz;
    vec4 brush = materialSample(coord + 0.37, 0.43, 2.0, pixel);
    finish.tint *= 1.0 + (brush.r - 0.5) * 0.18 * close;
    finish.relief += (brush.gb - 0.502) * 0.55 * close;
  }
  return finish;
}

const vec3 MORTAR_ALBEDO = vec3(0.27, 0.235, 0.19);
struct MasonryJoint { float coverage; float tone; vec2 relief; };
float jointCoverage(float offset, float period, float pixel) {
  float halfWidth = ${f(MORTAR_WIDTH_M / 2)};
  float footprint = max(pixel, 0.0005);
  float covered = max(0.0, min(offset + 0.5 * footprint, halfWidth) - max(offset - 0.5 * footprint, -halfWidth)) / footprint;
  return mix(${f(MORTAR_WIDTH_M)} / period, covered, clamp(2.0 - 3.0 * pixel / period, 0.0, 1.0));
}
float jointSlope(float offset) {
  return -clamp(offset / ${f(MORTAR_WIDTH_M)}, -1.0, 1.0) * (1.0 - smoothstep(${f(MORTAR_WIDTH_M / 2)}, ${f(1.5 * MORTAR_WIDTH_M)}, abs(offset)));
}
MasonryJoint masonryJoint(vec3 p, uint axis, float pixel) {
  MasonryJoint joint;
  joint.coverage = 0.0;
  joint.tone = 1.0;
  joint.relief = vec2(0.0);
  if (axis == 1u) return joint;
  float resolved = clamp(1.6 - pixel * 30.0, 0.0, 1.0);
  float row = (p.y - ORIGIN.y) / ${f(FACADE_CELL_M)};
  float course = floor(row);
  float bed = (fract(row + 0.5) - 0.5) * ${f(FACADE_CELL_M)};
  joint.coverage = jointCoverage(bed, ${f(FACADE_CELL_M)}, pixel);
  joint.relief.y = 0.5 * jointSlope(bed) * resolved;
  if (axis == 0u) {
    float shift = (uint(course) & 1u) == 1u ? 2.0 : 0.0;
    float run = ((p.z - ORIGIN.z) / ${f(FACADE_CELL_M)} - shift) / 3.0;
    float head = (fract(run + 0.5) - 0.5) * ${f(VOXEL_SIZE_M)};
    joint.coverage = 1.0 - (1.0 - joint.coverage) * (1.0 - jointCoverage(head, ${f(VOXEL_SIZE_M)}, pixel));
    joint.relief.x = 0.5 * jointSlope(head) * resolved;
    joint.tone = 1.0 + (valueNoise3(vec3(floor(run) * 0.73, course * 0.61, 9.0)) - 0.5) * 0.3 * resolved;
  }
  return joint;
}
`;

/** Reach of the pane ray into the facade's own cells, enough for drapes and blinds at any grazing angle. */
const PANE_INTERIOR_REACH_M = 0.6;

/**
 * Declares `traceBehindPane`: drapes and blinds are fine cells just behind a facade pane, so they
 * replace the coarse room hit when the transmitted ray meets one first. Requires the entity trace.
 */
export const PANE_INTERIOR_WGSL = /* wgsl */ `
// A one-cell diagonal sheet has different path lengths across each tread.
// Step just beyond the first cell, leaving the next row (curtains) intact.
fn diagonalPaneExit(wp: vec3<f32>, rd: vec3<f32>) -> vec3<f32> {
  let cell = ${f(FACADE_CELL_M)};
  let inside = wp + rd * 0.0004;
  let uv = fract((inside.xz - ORIGIN.xz) / cell);
  let edge = select(vec2<f32>(0.0), vec2<f32>(1.0), rd.xz > vec2<f32>(0.0));
  let travel = abs(edge - uv) * cell / max(abs(rd.xz), vec2<f32>(1e-6));
  return inside + rd * (min(travel.x, travel.y) + 0.0002);
}
fn traceBehindPane(start: vec3<f32>, rd: vec3<f32>, paneNormal: vec3<f32>, room: TraceHit) -> TraceHit {
  var best = room;
  let reach = min(room.t, ${f(PANE_INTERIOR_REACH_M)});
  let candidates = candidateEntities(start, rd, reach);
  for (var word = 0u; word < ${ENTITY_MASK_WORDS}u; word++) {
    var bits = maskWord(candidates, word);
    while (bits != 0u) {
      let i = word * 32u + countTrailingZeros(bits);
      bits &= bits - 1u;
      var h = traceEntity(entities[i], start, rd, min(best.t, reach));
      if (h.hit && h.t < best.t) {
        // A ray that starts inside a cell faces back out through the pane.
        if (h.t < 0.001) { h.normal = paneNormal; }
        best = h;
      }
    }
  }
  return best;
}
`;

export const PANE_INTERIOR_GLSL = /* glsl */ `
vec3 diagonalPaneExit(vec3 wp, vec3 rd) {
  float cell = ${f(FACADE_CELL_M)};
  vec3 inside = wp + rd * 0.0004;
  vec2 uv = fract((inside.xz - ORIGIN.xz) / cell);
  vec2 travel = abs(step(vec2(0.0), rd.xz) - uv) * cell / max(abs(rd.xz), vec2(1e-6));
  return inside + rd * (min(travel.x, travel.y) + 0.0002);
}
TraceHit traceBehindPane(vec3 start, vec3 rd, vec3 paneNormal, TraceHit room) {
  TraceHit best = room;
  float reach = min(room.t, ${f(PANE_INTERIOR_REACH_M)});
  EntityMask candidates = candidateEntities(start, rd, reach);
  for (int word = 0; word < ${ENTITY_MASK_WORDS}; word++) {
    uint bits = maskWord(candidates, word);
    while (bits != 0u) {
      uint bit = bits & (~bits + 1u);
      int i = word * 32 + int(floatBitsToUint(float(bit)) >> 23u) - 127;
      bits &= bits - 1u;
      TraceHit h = traceEntity(i, start, rd, min(best.t, reach));
      if (h.hit && h.t < best.t) {
        if (h.t < 0.001) h.normal = paneNormal;
        best = h;
      }
    }
  }
  return best;
}
`;
