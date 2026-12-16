import { bootLoader } from './ui/v4_shell/bootLoader';

const stage = document.getElementById('stage')!;
const progress = bootLoader(stage);

// Paint before loading the engine, simulation and renderer modules.
import('./game/client/game_client').then(({ startGameClient }) => startGameClient(stage, progress)).catch((error) => {
  console.error(error);
  progress(0, 'Load failed. Reload to retry.');
});
