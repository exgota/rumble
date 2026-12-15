import { startGameClient } from './game/client/game_client';

const stage = document.getElementById('stage')!;

startGameClient(stage).catch((error) => {
  console.error(error);
  const message = document.createElement('p');
  message.textContent = 'RUMBLE could not start. Reload the page, or try a recent desktop Chrome or Edge.';
  message.style.cssText =
    'position:absolute;inset:auto 0 12% 0;z-index:20;text-align:center;color:#fffef3;font:700 14px Menlo,monospace';
  stage.append(message);
});
