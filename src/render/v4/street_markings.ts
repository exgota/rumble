/**
 * Bell Exchange street surface as an analytic field, shared by the WebGPU and WebGL2 voxel shaders.
 *
 * The voxel ground carries the roadway, curb, rails and slot as 20 cm cells, which turn every curve
 * into teeth. On the pristine surface the shaders instead measure the distance to each transit
 * loop's surveyed centreline and paint the asphalt, the granite curb, the rails at true gauge, the
 * cable slot, the zebra bars and the centre lines at sub-centimetre precision. Crater floors sit at
 * least a voxel below the surveyed grade, so they keep their own voxel materials.
 */
import {
  CAB_PLAN,
  CAB_ROAD_HALF_WIDTH,
  CABLE_GAUGE,
  CIRCUIT_RADIUS,
  CREST_PAVING,
  CREST_SIDING,
  CROSSWALKS,
  CURB_WIDTH,
  ORIGIN_X,
  ORIGIN_Z,
  STREET_PROFILE,
  TRAM_PLAN,
  TRAM_ROAD_HALF_WIDTH,
  type CircuitPlan,
} from '../../voxel/city_survey';

type Point = [number, number];
type Arc = { arc: Point; side: Point; limit: number; radius: number };
type Segment = { from: Point; to: Point };
type Piece = Arc | Segment;

const f = (n: number) => {
  const s = Number(n.toFixed(5)).toString();
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};

/** The centreline of one loop in plan coordinates: corner and station arcs, and straight runs. */
function circuitPieces({ left, top, right, bottom, center, inset }: CircuitPlan): Piece[] {
  const r = CIRCUIT_RADIUS;
  const angle = Math.acos(1 - inset / (2 * r));
  const run = 2 * r * Math.sin(angle);
  const limit = Math.cos(angle);
  const [x1, x2, x3, x4] = [center - 8 - run, center - 8, center + 8, center + 8 + run];
  return [
    { arc: [left + r, top + r], side: [-1, -1], limit: 0, radius: r },
    { arc: [right - r, top + r], side: [1, -1], limit: 0, radius: r },
    { arc: [right - r, bottom - r], side: [1, 1], limit: 0, radius: r },
    { arc: [left + r, bottom - r], side: [-1, 1], limit: 0, radius: r },
    { from: [left, top + r], to: [left, bottom - r] },
    { from: [right, top + r], to: [right, bottom - r] },
    { from: [left + r, top], to: [x1, top] },
    { from: [x4, top], to: [right - r, top] },
    { from: [x2, top + inset], to: [x3, top + inset] },
    { from: [left + r, bottom], to: [x1, bottom] },
    { from: [x4, bottom], to: [right - r, bottom] },
    { from: [x2, bottom - inset], to: [x3, bottom - inset] },
    // Station insets: two tangent arcs into the platform and two back out, on both long sides.
    { arc: [x1, top + r], side: [1, -1], limit, radius: r },
    { arc: [x2, top + inset - r], side: [-1, 1], limit, radius: r },
    { arc: [x3, top + inset - r], side: [1, 1], limit, radius: r },
    { arc: [x4, top + r], side: [-1, -1], limit, radius: r },
    { arc: [x1, bottom - r], side: [1, 1], limit, radius: r },
    { arc: [x2, bottom - inset + r], side: [-1, -1], limit, radius: r },
    { arc: [x3, bottom - inset + r], side: [1, -1], limit, radius: r },
    { arc: [x4, bottom - r], side: [-1, 1], limit, radius: r },
  ];
}

/** The crest siding: a straight from the crest's west edge on the lobby heading, then one curve
 * that meets the tram loop's north straight tangentially where the straight leaves its corner. */
function sidingPieces(): Piece[] {
  const { heading, radius } = CREST_SIDING;
  const merge: Point = [TRAM_PLAN.left + CIRCUIT_RADIUS, TRAM_PLAN.top];
  const centre: Point = [merge[0], merge[1] - radius];
  const tangent: Point = [centre[0] - radius * Math.sin(heading), centre[1] + radius * Math.cos(heading)];
  const reach = (tangent[0] - CREST_PAVING.x) / Math.cos(heading);
  const start: Point = [CREST_PAVING.x, tangent[1] - reach * Math.sin(heading)];
  return [
    { arc: centre, side: [-1, 1], limit: Math.cos(heading), radius },
    { from: start, to: tangent },
  ];
}

type Dialect = 'wgsl' | 'glsl';

/** The offset from the nearest point of one piece to p; its length is the distance. */
function pieceTerm(piece: Piece, v2: string): string {
  if ('arc' in piece) {
    return `streetArcOffset(p, ${v2}(${f(piece.arc[0])}, ${f(piece.arc[1])}), ${v2}(${f(piece.side[0])}, ${f(piece.side[1])}), ${f(piece.limit)}, ${f(piece.radius)})`;
  }
  const [from, to] = [piece.from, piece.to];
  // Runs along an axis clamp directly; any other run projects onto its line.
  return from[0] === to[0] || from[1] === to[1]
    ? `p - clamp(p, ${v2}(${f(from[0])}, ${f(from[1])}), ${v2}(${f(to[0])}, ${f(to[1])}))`
    : `streetSegmentOffset(p, ${v2}(${f(from[0])}, ${f(from[1])}), ${v2}(${f(to[0])}, ${f(to[1])}))`;
}

/** The offset from a centreline to survey point `s`, in survey axes: its length is the distance
 * and its direction the gradient that orients a line's pixel footprint. `swap` reads the pieces in
 * a plan with x and z interchanged. */
function offsetFunction(name: string, pieces: Piece[], gate: string, swap: boolean, d: Dialect, groups: { when: string; from: number; to: number }[] = []): string {
  const v2 = d === 'wgsl' ? 'vec2<f32>' : 'vec2';
  const terms = pieces.map((piece) => pieceTerm(piece, v2));
  const grouped = new Set(groups.flatMap(({ from, to }) => terms.slice(from, to)));
  const always = terms.filter((term) => !grouped.has(term));
  // Pieces that cannot be nearest outside a region are skipped there; regions are spatially
  // coherent, so neighbouring fragments take the same branch.
  const body = `
  let p = s${swap ? '.yx' : ''};${gate}
  var nearest = ${v2}(1e4, 0.0);
${always.map((term) => `  nearest = streetNearer(nearest, ${term});`).join('\n')}
${groups.map(({ when, from, to }) => `  if (${when}) {\n${terms.slice(from, to).map((term) => `    nearest = streetNearer(nearest, ${term});`).join('\n')}\n  }`).join('\n')}
  return nearest${swap ? '.yx' : ''};`;
  return d === 'wgsl'
    ? `fn ${name}(s: vec2<f32>) -> vec2<f32> {${body}\n}\n`
    : `vec2 ${name}(vec2 s) {${body.replace(/\blet (\w+) = /g, (_, n: string) => `${n === 'rounded' ? 'float' : 'vec2'} ${n} = `).replace('var nearest', 'vec2 nearest')}\n}\n`;
}

function loopFunction(name: string, plan: CircuitPlan, d: Dialect): string {
  const v2 = d === 'wgsl' ? 'vec2<f32>' : 'vec2';
  const r = CIRCUIT_RADIUS;
  const half: Point = [(plan.right - plan.left) / 2, (plan.bottom - plan.top) / 2];
  const middle: Point = [(plan.left + plan.right) / 2, (plan.top + plan.bottom) / 2];
  // Station insets reach `inset` inside the rounded rectangle; beyond that the rectangle decides.
  const reach = TRAM_ROAD_HALF_WIDTH + CURB_WIDTH + plan.inset + 1;
  const gate = `
  let q = abs(p - ${v2}(${f(middle[0])}, ${f(middle[1])})) - ${v2}(${f(half[0] - r)}, ${f(half[1] - r)});
  let rounded = abs(length(max(q, ${v2}(0.0))) + min(max(q.x, q.y), 0.0) - ${f(r)});
  if (rounded > ${f(reach)}) { return ${v2}(rounded, 0.0); }`;
  // circuitPieces order: corners 0-3, side straights 4-5, north runs 6-8, south runs 9-11, north
  // station arcs 12-15, south station arcs 16-19. The corners and sides are mirror images about
  // the plan's centre lines, so the nearest of them always lies in the point's own quadrant. A
  // station's pieces lie within `station` of its centre; the gate bounds the distance by `reach`.
  const station = 8 + 2 * r * Math.sin(Math.acos(1 - plan.inset / (2 * r))) + reach;
  const north = `p.y < ${f(middle[1])}`, south = `p.y >= ${f(middle[1])}`;
  const west = `p.x < ${f(middle[0])}`, east = `p.x >= ${f(middle[0])}`;
  const near = `abs(p.x - ${f(plan.center)}) < ${f(station)}`;
  return offsetFunction(name, circuitPieces(plan), gate, plan.swap, d, [
    { when: `${west} && ${north}`, from: 0, to: 1 },
    { when: `${east} && ${north}`, from: 1, to: 2 },
    { when: `${east} && ${south}`, from: 2, to: 3 },
    { when: `${west} && ${south}`, from: 3, to: 4 },
    { when: west, from: 4, to: 5 },
    { when: east, from: 5, to: 6 },
    { when: north, from: 6, to: 8 },
    { when: `${north} && ${near}`, from: 8, to: 9 },
    { when: south, from: 9, to: 11 },
    { when: `${south} && ${near}`, from: 11, to: 12 },
    { when: `${north} && ${near}`, from: 12, to: 16 },
    { when: `${south} && ${near}`, from: 16, to: 20 },
  ]);
}

function sidingFunction(d: Dialect): string {
  const points = sidingPieces().flatMap((piece) => ('arc' in piece ? [] : [piece.from, piece.to]));
  const west = Math.min(...points.map((p) => p[0]));
  const east = TRAM_PLAN.left + CIRCUIT_RADIUS;
  const north = Math.min(...points.map((p) => p[1]));
  const south = TRAM_PLAN.top;
  const v2 = d === 'wgsl' ? 'vec2<f32>' : 'vec2';
  const gate = `
  if (p.x < ${f(west - 1)} || p.x > ${f(east + 1)} || p.y < ${f(north - 1)} || p.y > ${f(south + 1)}) { return ${v2}(1e4, 0.0); }`;
  return offsetFunction('sidingOffset', sidingPieces(), gate, false, d);
}

const profile = () => {
  const { level, west, westRun, westGrade, east, eastRun, eastGrade } = STREET_PROFILE;
  return `${f(level)} + clamp(${f(west)} - x, 0.0, ${f(westRun)}) * ${f(westGrade)} - clamp(x - ${f(east)}, 0.0, ${f(eastRun)}) * ${f(eastGrade)}`;
};

/** Shared helpers: the surveyed grade, the loop and siding distances, the crest rectangle and
 * band coverage over a pixel footprint. */
export function streetFieldSource(d: Dialect): string {
  const crest = CREST_PAVING;
  const primitives = d === 'wgsl'
    ? `fn streetArcOffset(p: vec2<f32>, centre: vec2<f32>, side: vec2<f32>, limit: f32, radius: f32) -> vec2<f32> {
  let v = p - centre;
  let l = max(length(v), 1e-4);
  return select(vec2<f32>(1e4, 0.0), v * (1.0 - radius / l), v.x * side.x >= 0.0 && v.y * side.y >= limit * l);
}
fn streetSegmentOffset(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let t = clamp(dot(p - a, b - a) / dot(b - a, b - a), 0.0, 1.0);
  return p - a - (b - a) * t;
}
fn streetNearer(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return select(a, b, dot(b, b) < dot(a, a)); }
`
    : `vec2 streetArcOffset(vec2 p, vec2 centre, vec2 side, float limit, float radius) {
  vec2 v = p - centre;
  float l = max(length(v), 1e-4);
  return v.x * side.x >= 0.0 && v.y * side.y >= limit * l ? v * (1.0 - radius / l) : vec2(1e4, 0.0);
}
vec2 streetSegmentOffset(vec2 p, vec2 a, vec2 b) {
  float t = clamp(dot(p - a, b - a) / dot(b - a, b - a), 0.0, 1.0);
  return p - a - (b - a) * t;
}
vec2 streetNearer(vec2 a, vec2 b) { return dot(b, b) < dot(a, a) ? b : a; }
`;
  const helpers = d === 'wgsl'
    ? `// Survey plan coordinates of a world position.
fn streetPlan(wp: vec3<f32>) -> vec2<f32> { return vec2<f32>(wp.x - (${f(ORIGIN_X)}), wp.z - (${f(ORIGIN_Z)})); }
// The surveyed street surface at plan x, in world metres.
fn streetGradeY(x: f32) -> f32 { return ${profile()}; }
// Signed distance outside the paved crest rectangle.
fn crestGap(p: vec2<f32>) -> f32 {
  let q = max(vec2<f32>(${f(crest.x)}, ${f(crest.z)}) - p, p - vec2<f32>(${f(crest.east)}, ${f(crest.south)}));
  return length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0);
}
// Fraction of a pixel footprint [d - w, d + w] that lies inside [lo, hi].
fn streetBand(d: f32, lo: f32, hi: f32, w: f32) -> f32 {
  return clamp((min(d + w, hi) - max(d - w, lo)) / (2.0 * w), 0.0, 1.0);
}
// Half the pixel footprint across a line whose distance field rises along \`gradient\`, given the
// plan-space screen derivatives. Lines seen end-on stay sharp; lines seen across stay smooth.
fn streetFootprint(gradient: vec2<f32>, planX: vec2<f32>, planY: vec2<f32>) -> f32 {
  let g = gradient / max(length(gradient), 1e-6);
  return max(0.5 * (abs(dot(g, planX)) + abs(dot(g, planY))), 0.002);
}
`
    : `vec2 streetPlan(vec3 wp) { return vec2(wp.x - (${f(ORIGIN_X)}), wp.z - (${f(ORIGIN_Z)})); }
float streetGradeY(float x) { return ${profile()}; }
float crestGap(vec2 p) {
  vec2 q = max(vec2(${f(crest.x)}, ${f(crest.z)}) - p, p - vec2(${f(crest.east)}, ${f(crest.south)}));
  return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}
float streetBand(float d, float lo, float hi, float w) {
  return clamp((min(d + w, hi) - max(d - w, lo)) / (2.0 * w), 0.0, 1.0);
}
float streetFootprint(vec2 gradient, vec2 planX, vec2 planY) {
  vec2 g = gradient / max(length(gradient), 1e-6);
  return max(0.5 * (abs(dot(g, planX)) + abs(dot(g, planY))), 0.002);
}
`;
  return `${primitives}${loopFunction('tramOffset', TRAM_PLAN, d)}${loopFunction('cabOffset', CAB_PLAN, d)}${sidingFunction(d)}${helpers}`;
}

/** Constants the fragment shaders use when they paint the street. */
export const STREET = {
  tramHalfWidth: f(TRAM_ROAD_HALF_WIDTH),
  cabHalfWidth: f(CAB_ROAD_HALF_WIDTH),
  curb: f(CURB_WIDTH),
  rail: f(CABLE_GAUGE / 2),
  tramCrossings: CROSSWALKS.flatMap((c) => (c.loop === 'tram' ? [[f(c.x), f(c.half)] as const] : [])),
  cabCrossings: CROSSWALKS.flatMap((c) => (c.loop === 'cab' ? [[f(c.z), f(c.half)] as const] : [])),
};
