// The maps modulate the palette, so the voxel byte remains authoritative for
// damage, material response and the rendered colour. See qa/pack_voxel_surfaces.mjs.
export const SURFACE_WIDTH = 512;
export const SURFACE_LAYERS = 10;
/** Array layers by content, with the width in metres that the scan covers. */
export const SURFACE_LAYER = {
  bark: { index: 5, metres: 1.5 },
  leaf: { index: 6, metres: 0.1 },
  granite: { index: 7, metres: 1.9 },
  sandstone: { index: 8, metres: 1.5 },
  plaster: { index: 9, metres: 1 },
} as const;
export const SURFACE_LEVELS = Math.log2(SURFACE_WIDTH) + 1;

/** Relative luminance, two tangent-space normal components and roughness.
 * Unpack separately compressed planes once, before the first submission. */
export async function loadSurfaceMaps(): Promise<Uint8Array<ArrayBuffer>[]> {
  const levels: Uint8Array<ArrayBuffer>[] = [];
  let source: Uint8Array<ArrayBuffer> | null = null;
  if (typeof DecompressionStream !== 'undefined') {
    const response = await fetch(new URL('../../voxel/city_data/world_surfaces.bin', import.meta.url));
    if (!response.ok || !response.body) throw new Error('Surface map download failed (' + response.status + ')');
    const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
    source = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  let position = 0;
  for (let level = 0; level < SURFACE_LEVELS; level++) {
    const width = SURFACE_WIDTH >> level;
    const count = width * width;
    const data = new Uint8Array(count * 4 * SURFACE_LAYERS);
    if (source) {
      for (let layer = 0; layer < SURFACE_LAYERS; layer++) {
        const start = layer * 4 * count;
        for (let channel = 0; channel < 4; channel++) {
          for (let i = start + channel; i < start + count * 4; i += 4) data[i] = source[position++];
        }
      }
    } else {
      // Older GL-only browsers without gzip streams still get the palette,
      // procedural surfacing and water. 128 is the neutral material value.
      data.fill(128);
    }
    levels.push(data);
  }
  if (source && position !== source.byteLength) throw new Error('Unexpected surface map size');
  return levels;
}
