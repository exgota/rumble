/**
 * The far field beyond the voxel slice: the San Francisco–Oakland Bay Bridge Western Span, Yerba
 * Buena and Treasure Islands, and the East Bay and Marin hills. One source is emitted for both the
 * WebGPU and WebGL2 composite passes, so the two backends draw the same skyline.
 *
 * The bridge keeps the real proportions: two 704 m main spans and their side spans meet at the
 * central concrete anchorage, 160 m towers with tapered legs, portal struts and X-bracing stand on
 * concrete piers, a 10.7 m deep double-deck stiffening truss carries the roadway at 69 m, and the
 * parabolic main cables hang their suspender ropes every 12.2 m. Each element is a ray-plane
 * intersection with its pixel footprint, so cables and ropes thin out into the haze instead of
 * aliasing, and every face is lit by the sun before the aerial perspective takes it.
 */
type Dialect = 'wgsl' | 'glsl';
type Point = [number, number];

const f = (n: number) => {
  const s = Number(n.toFixed(4)).toString();
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};
const v2 = ([x, z]: Point) => `vec2(${f(x)}, ${f(z)})`;
const normalize = ([x, z]: Point): Point => {
  const l = Math.hypot(x, z);
  return [x / l, z / l];
};

/** World metres. The SF anchorage stands in the north bay; the span runs north-west to the island. */
const ANCHORAGE: Point = [560, -760];
const AXIS = normalize([-0.598, -0.802]);
const ACROSS: Point = [-AXIS[1], AXIS[0]];
/** Distances along the axis from the SF anchorage. */
const SPAN = { towers: [354, 1058, 1766, 2470], centre: 1412, island: 2824, approach: -700 };
const DECK_TOP = 69.2;
const TRUSS_DEPTH = 10.7;
const SADDLE = 150;
const CABLE_PLANE = 11;
/** Yerba Buena Island's summit stands just past the bridge's landing; Treasure Island lies beyond. */
const ISLAND_CENTRE: Point = [ANCHORAGE[0] + AXIS[0] * (SPAN.island + 300), ANCHORAGE[1] + AXIS[1] * (SPAN.island + 300)];
const ISLAND_FACING = normalize([-ISLAND_CENTRE[0], -ISLAND_CENTRE[1]]);
const ISLAND_TANGENT: Point = (() => {
  const t: Point = [-ISLAND_FACING[1], ISLAND_FACING[0]];
  return t[0] * AXIS[0] + t[1] * AXIS[1] > 0 ? t : [-t[0], -t[1]];
})();
const MARIN_AZIMUTH = -1.25;

/** The far field in a neutral shading language: GLSL declarations, `pick` for selection. */
const SOURCE = `
float bridgeBand(float d, float lo, float hi, float w) {
  return clamp((min(d + w, hi) - max(d - w, lo)) / (2.0 * w), 0.0, 1.0);
}

// Main cable height and slope along the axis. Main spans sag to just above the deck at mid-span;
// side spans fall from the tower saddles to the anchorages.
vec2 bridgeCable(float s) {
  float y0 = -100.0;
  float y1 = -100.0;
  float a = 0.0;
  float b = 1.0;
  float sag = 9.0;
  if (s >= 0.0 && s < ${f(SPAN.towers[0])}) { a = 0.0; b = ${f(SPAN.towers[0])}; y0 = 64.0; y1 = ${f(SADDLE)}; }
  if (s >= ${f(SPAN.towers[1])} && s < ${f(SPAN.centre)}) { a = ${f(SPAN.towers[1])}; b = ${f(SPAN.centre)}; y0 = ${f(SADDLE)}; y1 = 88.0; }
  if (s >= ${f(SPAN.centre)} && s < ${f(SPAN.towers[2])}) { a = ${f(SPAN.centre)}; b = ${f(SPAN.towers[2])}; y0 = 88.0; y1 = ${f(SADDLE)}; }
  if (s >= ${f(SPAN.towers[3])} && s < ${f(SPAN.island)}) { a = ${f(SPAN.towers[3])}; b = ${f(SPAN.island)}; y0 = ${f(SADDLE)}; y1 = 74.0; }
  float g = (s - a) / (b - a);
  float l = b - a;
  vec2 cable = vec2(mix(y0, y1, g) - 4.0 * sag * g * (1.0 - g), (y1 - y0) / l - 4.0 * sag * (1.0 - 2.0 * g) / l);
  bool west = s >= ${f(SPAN.towers[0])} && s < ${f(SPAN.towers[1])};
  bool east = s >= ${f(SPAN.towers[2])} && s < ${f(SPAN.towers[3])};
  if (west || east) {
    float middle = pick(${f((SPAN.towers[2] + SPAN.towers[3]) / 2)}, ${f((SPAN.towers[0] + SPAN.towers[1]) / 2)}, west);
    float h = (s - middle) / 352.0;
    cable = vec2(73.0 + ${f(SADDLE - 73)} * h * h, 2.0 * ${f(SADDLE - 73)} * h / 352.0);
  }
  return cable;
}

// Coverage of steel (x) and concrete (y) in a cable plane at axis distance s and height y. ws and wy
// are the pixel footprint along the axis and in height.
vec2 bridgeSide(float s, float y, float ws, float wy) {
  float hs = 0.5 * ws;
  float hy = 0.5 * wy;
  float deck = ${f(DECK_TOP)};
  float bottom = ${f(DECK_TOP - TRUSS_DEPTH)};
  float steel = 0.0;
  float stone = 0.0;
  // Stiffening truss: chords, posts and Warren diagonals between the anchorages.
  if (s > -48.0 && s < ${f(SPAN.island + 30)}) {
    float panel = s / 11.6;
    float g = fract(panel);
    float odd = fract(floor(panel) * 0.5) * 2.0;
    float inside = bridgeBand(y, bottom, deck, hy);
    float chords = max(bridgeBand(y, bottom, bottom + 1.1, hy), bridgeBand(y, deck - 1.6, deck + 0.5, hy));
    float post = bridgeBand(min(g, 1.0 - g) * 11.6, -0.45, 0.45, hs) * inside;
    float diagonal = bridgeBand(abs(y - bottom - ${f(TRUSS_DEPTH)} * mix(g, 1.0 - g, odd)) * 0.735, -0.4, 0.4, 0.5 * (wy * 0.735 + ws * 0.678)) * inside;
    steel = max(chords, max(post, diagonal));
  }
  // The approach viaduct descends toward the city on plate girders and concrete bents.
  if (s <= -48.0 && s > ${f(SPAN.approach)}) {
    float top = mix(deck, 2.0, clamp((-48.0 - s) / ${f(-48 - SPAN.approach)}, 0.0, 1.0));
    steel = bridgeBand(y, top - 3.2, top + 0.4, hy);
    float bent = fract(s / 52.0);
    stone = bridgeBand(min(bent, 1.0 - bent) * 52.0, -2.2, 2.2, hs) * bridgeBand(y, -2.0, top - 3.2, hy);
  }
  // Tower legs taper toward the saddles; their caissons stand clear of the water.
  float tower = min(min(abs(s - ${f(SPAN.towers[0])}), abs(s - ${f(SPAN.towers[1])})), min(abs(s - ${f(SPAN.towers[2])}), abs(s - ${f(SPAN.towers[3])})));
  float taper = mix(4.6, 2.8, clamp((y - 12.0) / 148.0, 0.0, 1.0));
  steel = max(steel, bridgeBand(tower, -taper, taper, hs) * bridgeBand(y, 12.0, 160.0, hy));
  stone = max(stone, bridgeBand(tower, -13.0, 13.0, hs) * bridgeBand(y, -2.0, 12.0, hy));
  // Concrete anchorages: the central block between the two bridges, and both landings.
  float centre = abs(s - ${f(SPAN.centre)});
  float crown = 34.0 - max(y - 70.0, 0.0) * 0.6;
  stone = max(stone, bridgeBand(centre, -crown, crown, hs) * bridgeBand(y, -2.0, 90.0, hy));
  stone = max(stone, bridgeBand(s, -48.0, 0.0, hs) * bridgeBand(y, -2.0, 74.0, hy));
  stone = max(stone, bridgeBand(s, ${f(SPAN.island)}, ${f(SPAN.island + 40)}, hs) * bridgeBand(y, -2.0, 78.0, hy));
  // Main cables and their suspender ropes.
  vec2 cable = bridgeCable(s);
  float rise = abs(cable.y);
  float thick = 0.46 * sqrt(1.0 + rise * rise);
  steel = max(steel, bridgeBand(abs(y - cable.x), -thick, thick, 0.5 * (wy + ws * rise)));
  float rope = fract(s / 12.2);
  float hanging = pick(0.0, 1.0, tower > 6.0 && centre > 36.0 && s > 2.0 && s < ${f(SPAN.island - 2)});
  steel = max(steel, bridgeBand(min(rope, 1.0 - rope) * 12.2, -0.1, 0.1, hs) * bridgeBand(y, deck, cable.x, hy) * hanging);
  return vec2(steel, stone);
}

// Coverage of steel (x) and concrete (y) in a tower's transverse plane: tapered legs, the portal
// strut at the crown, struts between panels and X-bracing, two panels below the deck, three above.
vec2 bridgeTower(float q, float y, float wq, float wy) {
  float hq = 0.5 * wq;
  float hy = 0.5 * wy;
  float a = abs(q);
  float taper = mix(3.0, 1.9, clamp((y - 12.0) / 148.0, 0.0, 1.0));
  float steel = bridgeBand(a, ${f(CABLE_PLANE)} - taper, ${f(CABLE_PLANE)} + taper, hq) * bridgeBand(y, 12.0, 160.0, hy);
  float between = bridgeBand(a, -${f(CABLE_PLANE)}, ${f(CABLE_PLANE)}, hq);
  steel = max(steel, bridgeBand(y, 150.0, 160.0, hy) * between);
  float strut = max(max(bridgeBand(y, 35.2, 36.8, hy), bridgeBand(y, 57.2, 58.8, hy)), max(bridgeBand(y, 97.2, 98.8, hy), bridgeBand(y, 123.2, 124.8, hy)));
  steel = max(steel, strut * between);
  float y0 = 12.0;
  float y1 = 36.0;
  if (y >= 36.0) { y0 = 36.0; y1 = 58.0; }
  if (y >= 58.0) { y0 = 72.0; y1 = 98.0; }
  if (y >= 98.0) { y0 = 98.0; y1 = 124.0; }
  if (y >= 124.0) { y0 = 124.0; y1 = 150.0; }
  float g = (y - y0) / (y1 - y0);
  float slant = (y1 - y0) / sqrt((y1 - y0) * (y1 - y0) + 400.0);
  float brace = min(abs(q + 10.0 - 20.0 * g), abs(q - 10.0 + 20.0 * g)) * slant;
  float panel = bridgeBand(y, y0, y1, hy) * between;
  steel = max(steel, bridgeBand(brace, -0.6, 0.6, 0.5 * (wq * slant + wy)) * panel);
  float stone = bridgeBand(a, -20.0, 20.0, hq) * bridgeBand(y, -2.0, 12.0, hy);
  return vec2(steel, stone);
}

// A face of the bridge lit by the sun and the sky, then taken by the air between it and the eye.
vec3 bridgeShade(vec3 albedo, vec2 facing, float t, vec3 air) {
  vec3 sun = frame.sunColor.rgb * frame.sunDir.w * max(dot(vec3(facing.x, 0.0, facing.y), frame.sunDir.xyz), 0.0);
  vec3 sky = mix(frame.ambient.rgb, frame.skyZenith.rgb, 0.5);
  vec3 lit = albedo * (0.85 * sun + sky);
  return mix(air, lit, exp(-t * (0.00011 + frame.fogColor.a * 0.66)));
}

vec3 bridgeLayer(vec3 c, vec2 cover, vec2 facing, float t, vec3 air) {
  vec3 stone = bridgeShade(vec3(0.40, 0.38, 0.35), facing, t, air);
  vec3 steel = bridgeShade(vec3(0.27, 0.28, 0.29), facing, t, air);
  return mix(mix(c, stone, cover.y), steel, cover.x);
}

// Ray through one cable plane of the bridge.
vec3 bridgeSidePlane(vec3 behind, vec3 ro, vec3 rd, float plane, vec3 air) {
  vec3 c = behind;
  vec2 o = ro.xz - ${v2(ANCHORAGE)};
  float across = dot(rd.xz, ${v2(ACROSS)});
  float t = (plane - dot(o, ${v2(ACROSS)})) / pick(across, 1e-6, abs(across) < 1e-6);
  if (t > 1.0) {
    float s = dot(o, ${v2(AXIS)}) + t * dot(rd.xz, ${v2(AXIS)});
    float y = ro.y + t * rd.y;
    if (s > ${f(SPAN.approach)} && s < ${f(SPAN.island + 40)} && y > -2.0 && y < 162.0) {
      float pixel = 2.0 * frame.camBasis.w * frame.resolution.w * t;
      float ws = pixel * length(rd.xz) / max(abs(across), 0.03);
      vec2 facing = ${v2(ACROSS)} * pick(1.0, -1.0, across > 0.0);
      c = bridgeLayer(c, bridgeSide(s, y, ws, pixel), facing, t, air);
    }
  }
  return c;
}

// Ray through one tower's transverse plane.
vec3 bridgeTowerPlane(vec3 behind, vec3 ro, vec3 rd, float station, vec3 air) {
  vec3 c = behind;
  vec2 o = ro.xz - ${v2(ANCHORAGE)};
  float along = dot(rd.xz, ${v2(AXIS)});
  float t = (station - dot(o, ${v2(AXIS)})) / pick(along, 1e-6, abs(along) < 1e-6);
  if (t > 1.0) {
    float q = dot(o, ${v2(ACROSS)}) + t * dot(rd.xz, ${v2(ACROSS)});
    float y = ro.y + t * rd.y;
    if (abs(q) < 22.0 && y > -2.0 && y < 162.0) {
      float pixel = 2.0 * frame.camBasis.w * frame.resolution.w * t;
      float wq = pixel * length(rd.xz) / max(abs(along), 0.03);
      vec2 facing = ${v2(AXIS)} * pick(1.0, -1.0, along > 0.0);
      c = bridgeLayer(c, bridgeTower(q, y, wq, pixel), facing, t, air);
    }
  }
  return c;
}

// Far field beyond the voxel slice. Each layer tints the sky behind it, so it stays attached to the
// horizon at every weather phase: the hills as hazed silhouettes, the islands and the bridge as
// sunlit surfaces seen through the air between them and the eye.
vec3 farField(vec3 ro, vec3 rd, vec3 col) {
  vec3 c = col;
  float level = length(rd.xz);
  if (rd.y < 0.3 && level > 0.2) {
    float golden = smoothstep(0.0, 1.0, frame.prevCamPos.w);
    // Backlit layers keep the sky's brightness but little of its colour.
    vec3 veil = mix(col, mix(vec3(luminance(col)), col, 0.55), golden);
    float rise = rd.y / level;
    float azimuth = atan2(rd.x, -rd.z);
    float angle = 2.0 * frame.camBasis.w * frame.resolution.w;
    // Soft rolling ranges: the East Bay hills behind the islands, Mount Tamalpais to the west.
    float hills = (330.0 + 95.0 * sin(4.3 * azimuth + 0.6) + 48.0 * sin(9.7 * azimuth + 1.9) + 18.0 * sin(21.0 * azimuth + 0.4))
      * (1.0 - smoothstep(1.55, 1.95, abs(azimuth + 0.1)));
    float eastBay = clamp((hills - ro.y - rise * 11000.0) / (angle * 11000.0) + 0.5, 0.0, 1.0);
    float summit = (azimuth - (${f(MARIN_AZIMUTH)})) / 0.10;
    float ridge = (azimuth - (${f(MARIN_AZIMUTH + 0.12)})) / 0.30;
    float tam = 760.0 * exp(-summit * summit) + 470.0 * exp(-ridge * ridge);
    float marin = clamp((tam - ro.y - rise * 17000.0) / (angle * 17000.0) + 0.5, 0.0, 1.0);
    vec3 distantTone = veil * mix(vec3(0.66, 0.72, 0.80), vec3(0.50, 0.48, 0.46), golden);
    vec3 rangeTone = veil * mix(vec3(0.50, 0.56, 0.60), vec3(0.40, 0.39, 0.38), golden);
    c = mix(c, distantTone, marin);
    // Haze pools at the shoreline, so each range reads strongest along its crest.
    c = mix(c, rangeTone, eastBay * (0.55 + 0.45 * smoothstep(0.0, hills, ro.y + rise * 11000.0)));
    vec3 air = veil * mix(vec3(0.94, 0.96, 0.99), vec3(0.62, 0.58, 0.52), golden);
    // Yerba Buena Island's wooded summit and the flat fill of Treasure Island beyond it.
    float facing = dot(rd.xz, ${v2(ISLAND_FACING)});
    if (facing < -0.01) {
      float t = dot(${v2(ISLAND_CENTRE)} - ro.xz, ${v2(ISLAND_FACING)}) / facing;
      vec2 hit = ro.xz + rd.xz * t - ${v2(ISLAND_CENTRE)};
      float x = dot(hit, ${v2(ISLAND_TANGENT)});
      float y = ro.y + rd.y * t;
      float crest = 105.0 * exp(-x * x / 184900.0) * (1.0 + 0.05 * sin(x * 0.045) + 0.03 * sin(x * 0.13)) + 9.0 * smoothstep(380.0, 520.0, x) * (1.0 - smoothstep(1800.0, 1950.0, x));
      float island = clamp((crest - y) / (angle * t) + 0.5, 0.0, 1.0) * smoothstep(-900.0, -700.0, x) * (1.0 - smoothstep(1900.0, 2000.0, x));
      vec3 ground = mix(vec3(0.085, 0.10, 0.07), vec3(0.17, 0.16, 0.13), smoothstep(380.0, 520.0, x));
      c = mix(c, bridgeShade(ground, -normalize(rd.xz), t, air), island);
    }
    if (rise > -0.2 && rise < 0.35) {
      // The cable plane farther from the eye first, then the towers, then the nearer plane.
      float side = pick(-${f(CABLE_PLANE)}, ${f(CABLE_PLANE)}, dot(rd.xz, ${v2(ACROSS)}) > 0.0);
      c = bridgeSidePlane(c, ro, rd, side, air);
      c = bridgeTowerPlane(c, ro, rd, ${f(SPAN.towers[3])}, air);
      c = bridgeTowerPlane(c, ro, rd, ${f(SPAN.towers[2])}, air);
      c = bridgeTowerPlane(c, ro, rd, ${f(SPAN.towers[1])}, air);
      c = bridgeTowerPlane(c, ro, rd, ${f(SPAN.towers[0])}, air);
      c = bridgeSidePlane(c, ro, rd, -side, air);
    }
  }
  return c;
}
`;

const TYPES: Record<string, string> = { float: 'f32', vec2: 'vec2<f32>', vec3: 'vec3<f32>', bool: 'bool' };

function toWgsl(source: string): string {
  return source
    .replace(/^(float|vec2|vec3) (\w+)\(([^)]*)\) \{/gm, (_, type: string, name: string, params: string) => {
      const list = params.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
        const [t, n] = p.split(' ');
        return `${n}: ${TYPES[t]}`;
      });
      return `fn ${name}(${list.join(', ')}) -> ${TYPES[type]} {`;
    })
    .replace(/^(\s+)(?:float|vec2|vec3|bool) (\w+) = /gm, '$1var $2 = ')
    .replace(/\bvec2\(/g, 'vec2<f32>(')
    .replace(/\bvec3\(/g, 'vec3<f32>(')
    .replace(/\bpick\(/g, 'select(');
}

function toGlsl(source: string): string {
  return source.replace(/\bpick\(/g, 'mix(').replace(/\batan2\(/g, 'atan(');
}

/** The far field function `farField(ro, rd, col)` and its helpers in the given dialect. */
export const farFieldSource = (dialect: Dialect) => (dialect === 'wgsl' ? toWgsl(SOURCE) : toGlsl(SOURCE));
