import wordmark from './wordmark.svg?raw';
import './bootLoader.css';

export const downloadPhase = 'Downloading San Francisco';
export const buildingPhase = 'Building 6.67 cm Voxels';
export const shaderPhase = 'Warming GPU Shaders';

/** The scenery paints once. Only the cable car, progress fill and exit move. */
export function bootLoader(host: HTMLElement) {
  const screen = document.createElement('div');
  screen.className = 'rumble-boot';
  screen.innerHTML = `<div class="assembly">
    <svg class="bay" viewBox="0 0 400 146" aria-hidden="true">
      <circle cx="247" cy="79" r="60" fill="#ffb44c"/>
      <path fill="#bd6137" d="M12 113L51 99 92 104 137 87 207 88 233 75 275 79 309 97 369 104 391 117V129H12Z"/>
      <g fill="none" stroke="#ffe6aa" stroke-width="2">
        <path d="M208 89Q237 85 260 50Q294 110 332 67Q350 92 383 101M222 94L380 104"/>
        <path stroke-width="5" d="M260 111V44M332 111V62"/>
        <path d="M275 71V98M288 82V98M302 85V99M316 81V100M346 82V102"/>
      </g>
      <path fill="#64362c" d="M26 120V89H43V81H66V63H78V79H90V48H121V66H134V100H142L158 7 174 93V68H194V58H205V84H222V104H244V92H261V112H294V102H337V113H367V126Z"/>
      <path fill="#ffcc72" d="M143 99L158 7V99ZM90 48H98V89H90ZM175 68H181V94H175ZM194 58H199V91H194Z"/>
      <path fill="#221b17" d="M0 113L24 102V90L39 78 54 90V95L70 83 86 95V100L100 88 115 100V105H142V97H161V107H182V91H192V82H209V95H226V111H268V105H284V97H299V104H326V94L341 81 356 94V106H372L400 122V146H0Z"/>
      <path fill="#ffdf95" d="M33 92h4v8h-4zm10 0h4v8h-4zm21 5h4v8h-4zm10 0h4v8h-4zm21 6h4v8h-4zm10 0h4v8h-4zm230-9h4v8h-4zm10 0h4v8h-4z"/>
      <path stroke="#a88359" stroke-width="2" d="M0 130H400M36 136H364"/>
      <g class="cable-car">
        <path fill="#141210" d="M-2 96H50V128H-2Z"/>
        <path fill="#ffcc70" d="M0 94H48V98H0ZM6 90H42V94H6ZM3 100H45V115H3Z"/>
        <path stroke="#68382b" stroke-width="3" d="M10 99V115M19 99V115M29 99V115M38 99V115"/>
        <path fill="#e74d2d" d="M1 114H47V126H1Z"/>
        <path fill="#fff4ce" d="M18 116H30V123H18ZM44 117H48V121H44Z"/>
      </g>
    </svg>
    ${wordmark}
    <div class="rail"><div></div></div>
    <div class="status"><output aria-live="polite"></output><span></span></div>
  </div>`;
  host.append(screen);
  const output = screen.querySelector('output')!;
  const fill = screen.querySelector<HTMLElement>('.rail div')!;
  const percent = screen.querySelector('span')!;
  let previous = -1;
  function update(progress: number, label?: string) {
    const fraction = Math.max(0, Math.min(progress, 1));
    const phase = label ?? (fraction === 1 ? 'Ready' : downloadPhase);
    if (output.textContent !== phase) output.textContent = phase;
    const completed = Math.floor(fraction * 100);
    if (completed === previous) return;
    previous = completed;
    percent.textContent = completed + '%';
    fill.style.transform = 'scaleX(' + fraction + ')';
    if (fraction === 1) {
      screen.classList.add('complete');
      setTimeout(() => screen.remove(), 260);
    }
  }
  update(0);
  return update;
}
