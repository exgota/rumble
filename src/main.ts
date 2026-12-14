import type { RenderSnapshot } from './shared/contracts';

const root = document.getElementById('app');
if (root) {
  root.innerHTML = `<div style="color:#e6edf3;padding:24px;font-family:monospace">RUMBLE base scaffold ready. Waiting for sim, render, audio, ui, and net modules.</div>`;
}

export type { RenderSnapshot };
