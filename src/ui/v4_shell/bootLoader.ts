import wordmark from './wordmark.svg?raw';

function shade(color: string, factor: number) {
  return (
    'rgb(' +
    [1, 3, 5].map((offset) => Math.floor(parseInt(color.slice(offset, offset + 2), 16) * factor)).join(',') +
    ')'
  );
}

function miniature() {
  const bricks = [];
  const cream = '#fff4ce';
  for (let x = 0; x < 41; x++)
    for (let y = 0; y < 26; y++)
      for (let z = 0; z < 16; z++) {
        const distance = Math.abs(y - 12.5),
          column = x % 8,
          row = y < 13 ? y : 25 - y;
        const seed = (x * 79 + y * 139 + z * 23) % 101;
        let material = '',
          phase = 2;
        if (!z) {
          material = distance > 6 ? '#a3917c' : seed < 35 ? '#48464a' : '#535254';
          phase = 0;
        } else if (z === 1 && distance < 6) {
          phase = 1;
          if (distance === 0.5 && x % 6 < 4) material = '#ffda19';
          if (distance === 3.5 || distance === 2.5) material = distance === 3.5 ? '#beb6a7' : '#242427';
        }
        if (row < 7 && row > 0 && column > 0 && column < 7 && z) {
          const height = 5 + (Math.floor(x / 8 + (y > 12 ? 1 : 0)) % 3);
          const roof = height + Math.min(column, 7 - column);
          if (z <= roof) {
            material = ['#81b9a2', '#df9572', '#d4b467', '#9baebd', '#dfb4a4'][
              (Math.floor(x / 8) + (y > 12 ? 2 : 0)) % 5
            ];
            if (z === 1 || z === height) material = cream;
            if ((z === 2 || z === 4) && column % 2 === 0) material = '#374048';
            if (z > height) material = z === roof ? '#72504a' : cream;
          }
        }
        if (x >= 33 && y < 8 && z) {
          phase = 4;
          material =
            Math.max(Math.abs(x - 36), Math.abs(y - 4)) <= Math.floor((16 - z) / 4)
              ? z % 3 === 0
                ? '#c5b69f'
                : cream
              : '';
        }
        if (x >= 9 && x < 18 && y >= 9 && y <= 11 && z > 0 && z <= 4) {
          phase = 3;
          material = z === 4 ? '#632d20' : z === 3 && x % 2 ? '#242427' : z === 3 ? cream : '#dd4928';
        }
        if (!material) continue;
        bricks.push({
          x: 640 + (x - 20) * 8 + (y - 12.5) * 8,
          y: 306 - (x - 20) * 4 + (y - 12.5) * 4 - z * 8,
          depth: y - x + z,
          material,
          west: shade(material, 0.77),
          east: shade(material, 0.52),
          phase,
          order: (phase >= 2 ? z * 100 + x : seed) + seed / 100,
          threshold: 0,
        });
      }
  // Reserve visible progress for the tiny cable car and spire even on a coarse loader.
  const boundaries = [0, 0.23, 0.31, 0.81, 0.9, 1];
  for (let phase = 0; phase < 5; phase++) {
    const layer = bricks.filter((brick) => brick.phase === phase).sort((a, b) => a.order - b.order);
    layer.forEach((brick, index) => {
      brick.threshold = boundaries[phase] + ((boundaries[phase + 1] - boundaries[phase]) * (index + 1)) / layer.length;
    });
  }
  return bricks.sort((a, b) => a.depth - b.depth);
}

export function bootLoader(host: HTMLElement) {
  const screen = document.createElement('div');
  screen.style.cssText =
    'position:absolute;inset:0;display:grid;place-items:center;background:#141210;z-index:10;--paper:#fffef3;--ink:#141210';
  screen.innerHTML = `<div style="position:relative;width:min(100%,177.778vh);aspect-ratio:16/9;container-type:inline-size">
    <canvas width="2560" height="1440" style="width:100%;height:100%"></canvas>
    <div style="position:absolute;width:23.59375%;top:64.583%;left:50%;transform:translateX(-50%) rotate(-6deg)">${wordmark}</div>
    <output style="position:absolute;top:81.94%;left:0;width:100%;text-align:center;color:#c1b8a8;font:700 max(10px,1.016cqw) Menlo,monospace;letter-spacing:1.6px"></output>
  </div>`;
  host.append(screen);
  const context = screen.querySelector('canvas')!.getContext('2d')!;
  const output = screen.querySelector('output')!;
  const bricks = miniature();
  context.scale(2, 2);
  function polygon(color: string, ...points: number[]) {
    context.fillStyle = color;
    context.beginPath();
    for (let i = 0; i < points.length; i += 2) context.lineTo(points[i], points[i + 1]);
    context.closePath();
    context.fill();
  }
  // Call only on actual work completion. The first live frame must be ready before 1.
  return (progress: number, label?: string) => {
    const fraction = Math.max(0, Math.min(progress, 1));
    context.clearRect(0, 0, 1280, 720);
    for (const { x, y, material, west, east, threshold } of bricks) {
      if (threshold > fraction) continue;
      polygon(west, x - 8, y, x, y + 4, x, y + 12, x - 8, y + 8);
      polygon(east, x, y + 4, x + 8, y, x + 8, y + 8, x, y + 12);
      polygon(material, x, y - 4, x + 8, y, x, y + 4, x - 8, y);
    }
    output.textContent = label ?? Math.floor(fraction * 100) + '%';
    if (fraction === 1) screen.remove();
  };
}
