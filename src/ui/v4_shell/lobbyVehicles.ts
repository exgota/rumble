import * as THREE from 'three';
import { buildCybercabAsset, buildCableCarAsset, type HeroVoxelAsset } from '../../voxel/assets';
import { Appearance, materialSpec } from '../../voxel/materials';
import { meshVolume } from '../../voxel/mesher';

/** Decode the voxel renderer’s culled quads for the standalone Three showcase only. */
function voxelDisplay({ volume, pivot }: HeroVoxelAsset) {
  const words = meshVolume(volume);
  const positions = new Float32Array(words.length / 2 * 3);
  const colors = new Float32Array(positions.length);
  const indices: number[] = [];
  const color = new THREE.Color();
  for (let index = 0; index < words.length; index += 2) {
    const vertex = index / 2;
    const corner = words[index];
    const detail = words[index + 1];
    const spec = materialSpec(detail);
    const shade = 0.52 + 0.16 * ((detail >>> 8) & 3) + spec.emissive;
    color.setRGB(spec.rgb[0] / 255, spec.rgb[1] / 255, spec.rgb[2] / 255, THREE.SRGBColorSpace);
    color.multiplyScalar(shade).toArray(colors, vertex * 3);
    positions[vertex * 3] = ((corner & 1023) - pivot[0]) * volume.voxelSizeM;
    positions[vertex * 3 + 1] = (((corner >>> 10) & 511) - pivot[1]) * volume.voxelSizeM;
    positions[vertex * 3 + 2] = (((corner >>> 19) & 1023) - pivot[2]) * volume.voxelSizeM;
    if (vertex % 4 === 0) indices.push(vertex, vertex + 1, vertex + 2, vertex, vertex + 2, vertex + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true }));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** The standalone character viewer has no city stream. Build the same cubic assets locally. */
export function showcaseVehicles(propAsset: HeroVoxelAsset) {
  const cab = buildCybercabAsset('silver');
  cab.volume.data.forEach((material, index, cells) => {
    if (material === Appearance.Silver) cells[index] = Appearance.ChampagneSatin;
  });
  const cableCar = voxelDisplay(buildCableCarAsset());
  const ghost = cableCar.clone();
  ghost.material = cableCar.material.clone();
  ghost.material.transparent = true;
  return { cab: voxelDisplay(cab), cableCar, ghost, prop: voxelDisplay(propAsset) };
}
