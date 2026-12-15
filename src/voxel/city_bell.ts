import { CityBuilder, air, black, brass, concrete, cream, glass, gold, iron, mint, red, slate, steel, stone, trim, walnut } from './city_construction';
import { snap } from './city_survey';

export function bellHall(b: CityBuilder) {
  for (let i = 0; i < 140; i++) {
    const x = 82 + i * 0.2,
      bevel = Math.max(0, 5 - Math.min(i, 139 - i) * 0.2);
    const front = 74 + bevel,
      back = 102 - bevel;
    for (const y of [5.2, 9.2, 13.2]) {
      b.box(x, y - 0.4, front, x + 0.2, y, back, stone);
      if (y > 6) b.box(x, y - 0.6, front - 0.2, x + 0.2, y - 0.4, back + 0.2, concrete);
    }
    for (const z of [front, back - 0.6]) {
      b.box(x, 5.2, z, x + 0.2, 13.2, z + 0.6, cream);
      b.box(x, 13.2, z, x + 0.2, 14, z + 0.6, stone);
    }
    if (i < 3 || i >= 137) b.box(x, 5.2, front, x + 0.2, 14, back, cream);
  }
  // The diagonal returns carry paired iron lights and a continuous projecting belt.
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      for (let i = 0; i < 25; i++) {
        const x = 96 + sx * (9.1 + i * 0.2),
          z = 88 + sz * (13.9 - i * 0.2);
        const u = Math.abs((i - 12) * 0.2);
        for (const y of [5.2, 9.2]) {
          const top = y + 2.3 + Math.sqrt(Math.max(0, 1.15 ** 2 - 2 * (u - 1.1) ** 2));
          if (u >= 0.4 && u <= 1.8) b.post(x, y + 0.8, z, top, 0.4, glass);
          if (i % 6 === 0) b.post(x, y, z, y + 3.8, 0.4, stone);
          b.post(x, y + 3.6, z, y + 4, 0.6, concrete);
          b.post(x, y + 3.8, z, y + 4, 0.8, stone);
        }
      }
    }
  b.box(89, 8.6, 81, 103, 9.2, 95, air);
  b.box(90, 12.6, 82, 102, 13.2, 94, air);
  for (const alongZ of [true, false]) {
    for (const sign of [-1, 1]) {
      const edge = sign * 13.6;
      const facade = (u: number, y: number, radius: number, spring: number) => {
        const x = 96 + (alongZ ? edge : u),
          z = 88 + (alongZ ? u : edge);
        b.arch(x, y, z, radius, spring, alongZ, 1.2, iron);
      };
      facade(0, 5.2, 2.6, 2.6);
      for (const u of [-6, 6]) facade(u, 5.2, 1.6, 1.8);
      for (const u of [-6, -2, 2, 6]) facade(u, 9.8, 1.4, 1.4);
      for (const u of [-8.4, -4, 4, 8.4]) {
        const x = 96 + (alongZ ? edge : u),
          z = 88 + (alongZ ? u : edge);
        b.post(x, 5.2, z, 13.4, 0.8, stone);
        for (const top of [6, 9.2, 13.2]) b.post(x, top - 0.4, z, top, 1.2, concrete);
      }
      for (const u of [-6, 6]) {
        const x = 96 + (alongZ ? 6 * sign : u),
          z = 88 + (alongZ ? u : 6 * sign);
        b.post(x, 5.2, z, 9.2, 0.6, iron);
      }
    }
  }
  b.box(94, 13.2, 101.2, 98, 14.2, 102.2, air);
  for (const x of [84, 104]) {
    b.stairs(x, 5.2, 79, steel);
    b.stairs(x, 9.2, 92, steel, true);
  }
  // Four independent iron bearings pass through the gallery into the clock ring.
  for (const x of [91, 101])
    for (const z of [83, 93]) {
      b.post(x, 5.2, z, 13.2, 0.8, iron);
      for (const y of [5.2, 8.4, 12.4]) b.post(x, y, z, y + 0.8, 1.4, brass);
      for (const y of [9.2, 12.6]) {
        b.beam([x, y, z], [192 - x, y, z], 0.6, iron);
        b.beam([x, y, z], [x, y, 176 - z], 0.6, iron);
      }
    }
  b.box(94, 5.2, 86, 98, 6.4, 90, iron);
  for (const side of [87, 89]) {
    for (let i = 0; i < 48; i++) {
      const a = (i * Math.PI) / 24;
      b.post(96 + 1.8 * Math.cos(a), 7 + 1.8 * Math.sin(a), side, 7.4 + 1.8 * Math.sin(a), 0.4, brass);
      if (i % 6 === 0) b.beam([96, 7.2, side], [96 + 1.8 * Math.cos(a), 7.2 + 1.8 * Math.sin(a), side], 0.2, red);
    }
  }
  b.box(95.6, 6.8, 86, 96.4, 7.6, 90, walnut);
  // Four enamel dials, concentric bezels, twelve brass indices and two different hands.
  for (const sign of [-1, 1])
    for (const alongZ of [false, true]) {
      const dial = (u: number, y: number, d: number, width: number, height: number, m: number) => {
        const x = 96 + (alongZ ? sign * d : u),
          z = 88 + (alongZ ? u : sign * d);
        const w = alongZ ? 0.1 : width / 2,
          h = alongZ ? width / 2 : 0.1;
        b.box(x - w, y, z - h, x + w, y + height, z + h, m);
      };
      for (let i = -30; i < 30; i++) {
        const u = i * 0.2 + 0.1;
        for (const d of [5.5, 5.7]) dial(u, 13.2, d, 0.2, 12, Math.abs(u) > 5 ? concrete : stone);
        if (Math.abs(u) > 5) dial(u, 13.2, 5.9, 0.2, 12, trim);
        for (let j = -24; j < 24; j++) {
          const v = j * 0.2 + 0.1,
            r = Math.hypot(u, v);
          if (r > 4.8) continue;
          const t = Math.atan2(u, v),
            index = Math.abs(Math.sin(6 * t));
          const hand = (angle: number, length: number) => r < length && Math.abs(Math.sin(t - angle)) * r < 0.16 && Math.cos(t - angle) > 0;
          const m =
            r > 4.5
              ? brass
              : r > 4.1
                ? iron
                : r > 3.4 && index < 0.24
                  ? black
                  : r < 0.4
                    ? brass
                    : hand(-Math.PI / 3, 2.6) || hand(Math.PI / 3, 3.6)
                      ? black
                      : stone;
          dial(u, 19.2 + v - 0.1, 5.9, 0.2, 0.2, m);
          if (m !== stone) dial(u, 19.2 + v - 0.1, 6.1, 0.2, 0.2, m);
        }
      }
      for (const y of [13.4, 14, 24.4, 25]) dial(0, y, 5.9, 12.4, 0.2, brass);
    }
  b.box(94.6, 13.2, 93.2, 97.4, 16.4, 94.4, air);
  b.box(89.6, 25, 81.6, 102.4, 25.2, 94.4, iron);
  for (const x of [92, 99.8]) {
    b.post(x, 13.2, 88, 25.2, 0.4, iron);
    for (let i = 0; i < 30; i++) b.box(x, 13.2 + i * 0.4, 87.4, x + 0.4, 13.4 + i * 0.4, 88.6, steel);
  }
  for (let i = 0; i < 66; i++) {
    const y = 25.2 + i * 0.2,
      r = snap(6.4 * (1 - i / 66));
    for (const sign of [-1, 1]) {
      const x = 96 + sign * r,
        z = 88 + sign * r;
      b.box(x - 0.2, y, 88 - r, x + 0.2, y + 0.2, 88 + r, mint);
      b.box(96 - r, y, z - 0.2, 96 + r, y + 0.2, z + 0.2, mint);
      for (const t of [-1, -0.5, 0, 0.5, 1]) {
        b.post(x, y, 88 + t * r, y + 0.2, 0.4, slate);
        b.post(96 + t * r, y, z, y + 0.2, 0.4, slate);
      }
    }
  }
  b.post(96, 37.8, 88, 40.6, 0.4, brass);
  b.post(96, 39.8, 88, 40.4, 0.8, gold);
  b.post(96, 40.6, 88, 40.8, 0.2, gold);
}
