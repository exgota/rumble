import { bootLoader } from './ui/v4_shell/bootLoader';

const stage = document.getElementById('stage')!;
const progress = bootLoader(stage);

// Paint before loading the engine, simulation and renderer modules.
import('./game/client/game_client').then(({ startGameClient }) => startGameClient(stage, progress)).catch((error) => {
  console.error(error);
  // Name the cause on screen: a failed load is otherwise only diagnosable from the console.
  const cause = (error instanceof Error ? error.message : String(error)).slice(0, 120);
  progress(0, 'Load failed. Reload to retry. ' + cause);
});
