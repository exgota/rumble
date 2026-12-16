import wordmark from './wordmark.svg?raw';
import './bootLoader.css';

export const downloadPhase = 'Downloading San Francisco';
export const buildingPhase = 'Building 6.67 cm Voxels';
export const shaderPhase = 'Warming GPU Shaders';

interface Brick {
  x: number;
  y: number;
  depth: number;
  material: string;
  west: string;
  east: string;
  phase: number;
  order: number;
  threshold: number;
}

function shade(color: string, factor: number) {
  return (
    'rgb(' +
    [1, 3, 5].map((offset) => Math.floor(parseInt(color.slice(offset, offset + 2), 16) * factor)).join(',') +
    ')'
  );
}

function miniature(): Brick[] {
  const bricks: Brick[] = [];
  const cream = '#fff4ce';
  for (let x = 0; x < 41; x++)
    for (let y = 0; y < 26; y++)
      for (let z = 0; z < 16; z++) {
        const distance = Math.abs(y - 12.5),
          column = x % 8,
          row = y < 13 ? y : 25 - y;
        const seed = (x * 79 + y * 139 + z * 23) % 101;
        let material = '',
          phase = 2,
          house = 0;
        if (!z) {
          material = distance > 6 ? '#a3917c' : seed < 35 ? '#48464a' : '#535254';
          phase = 0;
        } else if (z === 1 && distance < 6) {
          phase = 1;
          if (distance === 0.5 && x % 6 < 4) material = '#ffda19';
          if (distance === 3.5 || distance === 2.5) material = distance === 3.5 ? '#beb6a7' : '#242427';
        }
        if (row < 7 && row > 0 && column > 0 && column < 7 && z) {
          const blockX = Math.floor(x / 8);
          const south = y > 12 ? 1 : 0;
          house = blockX * 2 + south;
          const height = 5 + ((blockX + south) % 3);
          const roof = height + Math.min(column, 7 - column);
          if (z <= roof) {
            material = ['#81b9a2', '#df9572', '#d4b467', '#9baebd', '#dfb4a4'][(blockX + south * 2) % 5];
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
        // Build the street and rails first, then raise Painted Ladies house-by-house from the ground up,
        // followed by the red cable car and Transamerica spire.
        const order =
          phase === 2
            ? house * 250 + z * 14 + column + seed / 100
            : phase >= 3
              ? z * 100 + x + seed / 100
              : seed + seed / 100;
        bricks.push({
          x: 640 + (x - 20) * 8 + (y - 12.5) * 8,
          y: 306 - (x - 20) * 4 + (y - 12.5) * 4 - z * 8,
          depth: y - x + z,
          material,
          west: shade(material, 0.77),
          east: shade(material, 0.52),
          phase,
          order,
          threshold: 0,
        });
      }
  const boundaries = [0, 0.2, 0.28, 0.82, 0.91, 1];
  for (let phase = 0; phase < 5; phase++) {
    const layer = bricks.filter((brick) => brick.phase === phase).sort((a, b) => a.order - b.order);
    layer.forEach((brick, index) => {
      brick.threshold = boundaries[phase] + ((boundaries[phase + 1] - boundaries[phase]) * (index + 1)) / layer.length;
    });
  }
  return bricks.sort((a, b) => a.depth - b.depth);
}

/** Miniature isometric San Francisco voxel city that grows ground-up, house by house, coalesced to rAF. */
export function bootLoader(host: HTMLElement) {
  const screen = document.createElement('div');
  screen.className = 'rumble-boot';
  screen.innerHTML = `<div class="stage">
    <canvas width="1280" height="720" aria-hidden="true"></canvas>
    <div class="wordmark">${wordmark}</div>
    <div class="footer">
      <div class="rail"><div></div></div>
      <div class="status"><output aria-live="polite"></output><span></span></div>
    </div>
  </div>`;
  host.append(screen);
  const context = screen.querySelector('canvas')!.getContext('2d')!;
  const output = screen.querySelector('output')!;
  const fill = screen.querySelector<HTMLElement>('.rail div')!;
  const percent = screen.querySelector<HTMLElement>('.status span')!;
  const bricks = miniature();
  let target = 0;
  let rendered = -1;
  let raf = 0;
  let previousPercent = -1;

  function draw(fraction: number) {
    rendered = fraction;
    context.clearRect(0, 0, 1280, 720);
    for (let index = 0; index < bricks.length; index++) {
      const brick = bricks[index];
      if (brick.threshold > fraction) continue;
      const { x, y } = brick;
      context.fillStyle = brick.west;
      context.beginPath();
      context.moveTo(x - 8, y);
      context.lineTo(x, y + 4);
      context.lineTo(x, y + 12);
      context.lineTo(x - 8, y + 8);
      context.closePath();
      context.fill();

      context.fillStyle = brick.east;
      context.beginPath();
      context.moveTo(x, y + 4);
      context.lineTo(x + 8, y);
      context.lineTo(x + 8, y + 8);
      context.lineTo(x, y + 12);
      context.closePath();
      context.fill();

      context.fillStyle = brick.material;
      context.beginPath();
      context.moveTo(x, y - 4);
      context.lineTo(x + 8, y);
      context.lineTo(x, y + 4);
      context.lineTo(x - 8, y);
      context.closePath();
      context.fill();
    }
  }

  function scheduleDraw() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (rendered !== target) draw(target);
    });
  }

  function update(progress: number, label?: string) {
    const fraction = Math.max(0, Math.min(progress, 1));
    target = fraction;
    const phase = label ?? (fraction === 1 ? 'Ready' : downloadPhase);
    if (output.textContent !== phase) output.textContent = phase;
    const completed = Math.floor(fraction * 100);
    if (completed !== previousPercent) {
      previousPercent = completed;
      percent.textContent = completed + '%';
      fill.style.transform = 'scaleX(' + fraction + ')';
      scheduleDraw();
    }
    if (fraction === 1) {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      draw(1);
      screen.classList.add('complete');
      setTimeout(() => screen.remove(), 260);
    }
  }

  draw(0);
  update(0);
  return update;
}
