import * as THREE from 'three';

const cube = new THREE.BoxGeometry();

// Bake static runs of voxels into one indexed draw per independently moving part.
export class VoxelMesh {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];
  private color = new THREE.Color();

  box(color: number, x: number, y: number, z: number, width: number, height: number, depth: number, shade = 1) {
    this.color.setHex(color).multiplyScalar(shade);
    const { position, normal } = cube.attributes;
    const first = this.positions.length / 3;
    for (let index = 0; index < position.count; index++) {
      this.positions.push(
        x + position.getX(index) * width,
        y + position.getY(index) * height,
        z + position.getZ(index) * depth,
      );
      this.normals.push(normal.getX(index), normal.getY(index), normal.getZ(index));
      this.colors.push(this.color.r, this.color.g, this.color.b);
    }
    for (const index of cube.index!.array) this.indices.push(first + index);
  }

  // Each horizontal strip is one solid run parallel to X.
  oval(color: number, x: number, y: number, z: number, width: number, height: number, depth: number, rows = 12) {
    for (let row = 0; row < rows; row++) {
      const offset = (row + 0.5) / rows - 0.5;
      const extent = Math.round(rows * Math.sqrt(1 - 4 * offset * offset)) / rows;
      this.box(color, x, y, z + offset * depth, width * extent, height, depth / rows, 1 - 0.018 * (row % 3));
    }
  }

  finish(shininess = 14, specular = 0x252525) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({ vertexColors: true, shininess, specular }));
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
}
