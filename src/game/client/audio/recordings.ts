import type { Cue } from './registry';

// Load the six signatures and combat feedback first. File names match the cue IDs.
export const recordings: readonly Cue[] = [
  'carbine', 'rocket', 'mortar', 'ignite', 'cutter', 'gravSling',
  'charge', 'portalRing', 'hit', 'headshot', 'shieldBreak', 'elimination',
  'blastNear', 'bolt', 'carbineTail', 'rocketBody', 'rocketTail', 'bounce',
  'metalBite', 'brickBite', 'steamVent', 'overheat', 'slingHum', 'strain',
  'grab', 'slingDrop', 'openA', 'openB', 'portalSnap', 'traversal',
  'portalHum', 'carbineDraw', 'rocketDraw', 'mortarDraw', 'cutterDraw', 'slingDraw',
  'portalDraw', 'magazineEject', 'magazineInsert', 'rack', 'shellEject', 'shellInsert',
  'shellLock', 'mortarEject', 'mortarInsert', 'mortarLock', 'dryFire', 'detonator',
  'stick', 'c4Throw', 'blastMiddle', 'blastFar', 'detonate', 'mortarBlast',
  'glass', 'wood', 'steel', 'brick', 'stone', 'asphalt',
  'crater', 'breach', 'warning', 'collapse', 'falling', 'slam',
  'settle', 'stepAsphalt', 'stepStone', 'stepWood', 'stepMetal', 'stepRubble',
  'splash', 'sprint', 'jump', 'landSoft', 'landHeavy', 'slide',
  'slideAsphalt', 'slideStone', 'slideWood', 'slideHop', 'wallrun', 'wallKick',
  'mantle', 'lurch', 'grappleLaunch', 'anchor', 'reel', 'release',
  'wind', 'dunk', 'railClatter', 'cableBell', 'foghorn', 'gull',
  'breeze', 'motor', 'tires', 'brake', 'dent', 'hoodThump',
  'derail', 'railCrash', 'wreck', 'hydrant', 'geyser', 'damage',
  'heartbeat', 'recharge', 'airshot', 'wallSlam', 'bayDunk', 'cabCrush',
  'facadeCrush', 'cableCrush', 'cutterReady', 'reject', 'whistle', 'fuse',
  'armed', 'defuse', 'recharged',
];
