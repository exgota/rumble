import * as THREE from 'three';

/**
 * Cross-section of a molded part, measured in the owning joint's space.
 * `front` and `back` are half depths toward +Z and -Z. `squareness` is the
 * superellipse exponent: 2 is an ellipse, higher values are boxier.
 */
export interface Section {
  y: number;
  width: number;
  front: number;
  back: number;
  offsetX?: number;
  offsetZ?: number;
  squareness?: number;
}

export interface ShellOptions {
  bottomCap?: number;
  topCap?: number;
  radialSegments?: number;
  rings?: number;
}

export interface SurfacePoint {
  position: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface Shell {
  geometry: THREE.BufferGeometry;
  /** Point on the molded surface. Theta 0 is +X, PI / 2 is +Z (the front). */
  surface(theta: number, y: number): SurfacePoint;
}

type Profile = Required<Section>;

/** Monotone cubic interpolation so a sculpted silhouette never overshoots its sections. */
function monotoneCurve(positions: number[], values: number[]) {
  const count = positions.length;
  const slopes = positions.slice(1).map((position, index) => (values[index + 1] - values[index]) / (position - positions[index]));
  const tangents = values.map((_, index) => {
    if (index === 0) return slopes[0];
    if (index === count - 1) return slopes[count - 2];
    return slopes[index - 1] * slopes[index] <= 0 ? 0 : (slopes[index - 1] + slopes[index]) / 2;
  });
  slopes.forEach((slope, index) => {
    if (slope === 0) {
      tangents[index] = tangents[index + 1] = 0;
      return;
    }
    const length = Math.hypot(tangents[index] / slope, tangents[index + 1] / slope);
    if (length > 3) {
      tangents[index] *= 3 / length;
      tangents[index + 1] *= 3 / length;
    }
  });
  return (position: number) => {
    let index = 0;
    while (index < count - 2 && position > positions[index + 1]) index++;
    const width = positions[index + 1] - positions[index];
    const t = THREE.MathUtils.clamp((position - positions[index]) / width, 0, 1);
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * values[index] +
      (t3 - 2 * t2 + t) * width * tangents[index] +
      (-2 * t3 + 3 * t2) * values[index + 1] +
      (t3 - t2) * width * tangents[index + 1]
    );
  };
}

function ringPoint(profile: Profile, theta: number, target: THREE.Vector3) {
  const cosine = Math.cos(theta);
  const sine = Math.sin(theta);
  const power = 2 / profile.squareness;
  return target.set(
    profile.offsetX + (profile.width / 2) * Math.sign(cosine) * Math.abs(cosine) ** power,
    profile.y,
    profile.offsetZ + (sine > 0 ? profile.front : profile.back) * Math.sign(sine) * Math.abs(sine) ** power,
  );
}

/** Lofts a closed molded shell through the sections, with rounded end caps. */
export function createShell(sections: Section[], options: ShellOptions = {}): Shell {
  const { bottomCap = 0.012, topCap = 0.012, radialSegments = 48, rings = 36 } = options;
  const keys = ['width', 'front', 'back', 'offsetX', 'offsetZ', 'squareness'] as const;
  const complete = sections.map((section) => ({ offsetX: 0, offsetZ: 0, squareness: 2.4, ...section }));
  const heights = complete.map((section) => section.y);
  const curves = keys.map((key) => monotoneCurve(heights, complete.map((section) => section[key])));
  const profileAt = (y: number): Profile => {
    const profile = { y } as Profile;
    keys.forEach((key, index) => (profile[key] = curves[index](y)));
    return profile;
  };

  const first = heights[0];
  const last = heights[heights.length - 1];
  const profiles: Profile[] = [];
  const capSteps = 8;
  const capRing = (end: Profile, step: number, height: number, direction: 1 | -1): Profile => {
    const angle = (step / capSteps) * (Math.PI / 2);
    const scale = Math.max(Math.cos(angle), 0.001);
    return {
      ...end,
      y: end.y + direction * height * Math.sin(angle),
      width: end.width * scale,
      front: end.front * scale,
      back: end.back * scale,
    };
  };
  for (let step = capSteps; step > 0; step--) profiles.push(capRing(profileAt(first), step, bottomCap, -1));
  for (let ring = 0; ring <= rings; ring++) profiles.push(profileAt(first + ((last - first) * ring) / rings));
  for (let step = 1; step <= capSteps; step++) profiles.push(capRing(profileAt(last), step, topCap, 1));

  // Texture V follows the surface length so printed detail is not squashed on the caps.
  const lengths = [0];
  for (let index = 1; index < profiles.length; index++) {
    const step = Math.hypot(profiles[index].y - profiles[index - 1].y, (profiles[index].width - profiles[index - 1].width) / 2);
    lengths.push(lengths[index - 1] + step);
  }
  const total = lengths[lengths.length - 1];

  const columns = radialSegments + 1;
  const positions = new Float32Array(profiles.length * columns * 3);
  const uvs = new Float32Array(profiles.length * columns * 2);
  const indices: number[] = [];
  const point = new THREE.Vector3();
  profiles.forEach((profile, row) => {
    for (let column = 0; column < columns; column++) {
      const vertex = row * columns + column;
      ringPoint(profile, (column / radialSegments) * Math.PI * 2, point).toArray(positions, vertex * 3);
      // U runs against theta so that printed text reads correctly from outside.
      uvs.set([1 - column / radialSegments, lengths[row] / total], vertex * 2);
      if (row < profiles.length - 1 && column < radialSegments) {
        indices.push(vertex, vertex + columns, vertex + 1, vertex + 1, vertex + columns, vertex + columns + 1);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const left = new THREE.Vector3();
  const right = new THREE.Vector3();
  profiles.forEach((_, row) => {
    const start = row * columns;
    const end = start + radialSegments;
    left.fromBufferAttribute(normals, start).add(right.fromBufferAttribute(normals, end)).normalize();
    normals.setXYZ(start, left.x, left.y, left.z);
    normals.setXYZ(end, left.x, left.y, left.z);
  });
  for (let column = 0; column < columns; column++) {
    normals.setXYZ(column, 0, -1, 0);
    normals.setXYZ((profiles.length - 1) * columns + column, 0, 1, 0);
  }

  const around = new THREE.Vector3();
  const along = new THREE.Vector3();
  const surface = (theta: number, y: number): SurfacePoint => {
    const height = THREE.MathUtils.clamp(y, first, last);
    const position = ringPoint(profileAt(height), theta, new THREE.Vector3());
    ringPoint(profileAt(height), theta + 0.01, around).sub(position);
    ringPoint(profileAt(Math.min(last, height + 0.004)), theta, along).sub(
      ringPoint(profileAt(Math.max(first, height - 0.004)), theta, point),
    );
    return { position, normal: along.clone().cross(around).normalize() };
  };
  return { geometry, surface };
}

/** A round printed target that follows the curvature of its host shell. */
export function createDecal(shell: Shell, theta: number, y: number, radius: number, lift = 0.0016) {
  const rings = 8;
  const segments = 40;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  // Arc length along a superellipse is not proportional to theta, so walk the ring to stay round.
  const walk = (direction: 1 | -1) => {
    const angles = [theta];
    const lengths = [0];
    const previous = shell.surface(theta, y).position;
    while (lengths[lengths.length - 1] < radius && angles.length < 600) {
      const angle = angles[angles.length - 1] + direction * 0.004;
      const next = shell.surface(angle, y).position;
      lengths.push(lengths[lengths.length - 1] + next.distanceTo(previous));
      angles.push(angle);
      previous.copy(next);
    }
    return (length: number) => {
      let index = 1;
      while (index < lengths.length - 1 && lengths[index] < length) index++;
      const span = lengths[index] - lengths[index - 1] || 1;
      return THREE.MathUtils.lerp(angles[index - 1], angles[index], THREE.MathUtils.clamp((length - lengths[index - 1]) / span, 0, 1));
    };
  };
  // Screen right is toward decreasing theta when seen from outside.
  const rightward = walk(-1);
  const leftward = walk(1);
  for (let ring = 0; ring <= rings; ring++) {
    for (let segment = 0; segment <= segments; segment++) {
      const angle = (segment / segments) * Math.PI * 2;
      const across = (Math.cos(angle) * ring) / rings;
      const upward = (Math.sin(angle) * ring) / rings;
      const angleAt = across >= 0 ? rightward(across * radius) : leftward(-across * radius);
      const { position, normal } = shell.surface(angleAt, y + upward * radius);
      position.addScaledVector(normal, lift);
      positions.push(position.x, position.y, position.z);
      normals.push(normal.x, normal.y, normal.z);
      uvs.push(0.5 + across * 0.5, 0.5 + upward * 0.5);
    }
  }
  const columns = segments + 1;
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const vertex = ring * columns + segment;
      indices.push(vertex, vertex + columns, vertex + columns + 1, vertex, vertex + columns + 1, vertex + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}
