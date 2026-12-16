/** Public entry of the Rumble v4 simulation. */
export { V4Simulation, KO_RULES, initializePhysics, type V4RosterEntry, type V4SimulationOptions, type V4InputProvider, type CityDefinition } from './simulation.ts';
export { MATCH_RULES, MatchDirector } from './rivals_match.ts';
export { WEAPON_TUNING, CombatSystem } from './combat_weapons.ts';
export { BOT_TUNING, DuelBot, type BotIntent, type BotBark, type BotToyboxHooks } from './botAi.ts';
export {
  BOT_TIERS,
  BOT_TIER_IDS,
  DEFAULT_BOT_TIER,
  MACRO_ACTIONS,
  OBSERVATION_FIELDS,
  OBSERVATION_SIZE,
  botSeatLabel,
  buildObservation,
  evaluateMacroPolicy,
  isBotTierId,
  parseMacroPolicyWeights,
  type BotTier,
  type BotTierId,
  type MacroAction,
  type MacroCandidate,
  type MacroPolicyWeights,
} from './bot_policy.ts';
export { TACTICS_TUNING } from './bot_tactics.ts';
export { PERCEPTION_TUNING } from './bot_perception.ts';
export { AIM_TUNING } from './bot_aim.ts';
export { NAV_TUNING, buildNavGraph } from './bot_navigation.ts';
export { APEX_TUNING } from './apex_movement.ts';
export { CABLE_CAR_BELL_PARTIALS_HZ, CABLE_CAR_DIMENSIONS, CABLE_SPEED_MPS, CYBERCAB_DIMENSIONS } from './traffic_ragdoll.ts';
export {
  BAY_SEAWALL_Z,
  BAY_WATER_SURFACE_Y,
  CALIFORNIA_STREET_GRADE,
  createCityLayout,
  isBayWater,
  isOnRailTrack,
  streetElevationAt,
  streetSlopeAt,
  type BuildingFootprint,
  type CityLayout,
} from './terrain.ts';
export { NEUTRAL_INPUT, type V4PlayerInput, type V4RenderSnapshot, type V4SimEvent, type V4Telemetry } from './simulation_types.ts';
