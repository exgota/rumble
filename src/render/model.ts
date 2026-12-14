import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const glass = 1,
  trim = 2,
  lamp = 3,
  windowPane = 4;

// Assemble normalized models once. Every color section in a model shares one draw.
export class Model {
  private pieces: THREE.BufferGeometry[] = [];

  add(geometry: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, finish = 0) {
    const part = geometry.index ? geometry.toNonIndexed() : geometry;
    const tint = new THREE.Color(color);
    const colors = new Float32Array(part.attributes.position.count * 3);
    for (let offset = 0; offset < colors.length; offset += 3) tint.toArray(colors, offset);
    part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    part.setAttribute('finish', new THREE.BufferAttribute(new Float32Array(colors.length / 3).fill(finish), 1));
    part.translate(x, y, z);
    this.pieces.push(part);
  }

  box(color: number, x: number, y: number, z: number, w: number, h: number, d: number, rounding = 0, finish = 0) {
    this.add(
      rounding ? new RoundedBoxGeometry(w, h, d, 1, rounding) : new THREE.BoxGeometry(w, h, d),
      color,
      x,
      y,
      z,
      finish
    );
  }

  beam(color: number, start: THREE.Vector3, end: THREE.Vector3, width: number, finish = 0) {
    const delta = end.clone().sub(start);
    const center = start.clone().lerp(end, 0.5);
    const part = new THREE.BoxGeometry(width, delta.length(), width);
    part.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize()));
    this.add(part, color, center.x, center.y, center.z, finish);
  }

  // Project a continuous masonry pattern over the faces of separate mouldings.
  projected(width: number, height: number, depth: number) {
    const geometry = this.finish();
    const { position, normal, uv } = geometry.attributes;
    for (let index = 0; index < position.count; index++) {
      const side = Math.abs(normal.getX(index)) > 0.7;
      const top = Math.abs(normal.getY(index)) > 0.7;
      uv.setXY(
        index,
        side ? depth * position.getZ(index) : width * position.getX(index),
        top ? depth * position.getZ(index) : height * position.getY(index)
      );
    }
    return geometry;
  }

  finish() {
    return mergeGeometries(this.pieces);
  }
}
