/**
 * Desktop mouse and keyboard, sampled once a frame into the simulation's input record. A tap that
 * starts and ends between two frames is still delivered.
 */
import { NEUTRAL_INPUT, type V4PlayerInput } from '../../sim/v4';
import { pointerCaptureDisabled } from '../../shared/pointer_lock';
import type { LoadoutSlot } from '../../shared/v4_protocol';

export interface ControlHooks {
  /** Whether the mouse and keys drive the player right now. */
  playing: () => boolean;
  sensitivity: () => number;
  /** Return true to consume a key before it becomes game input. */
  shortcut: (code: string) => boolean;
  look: (dx: number, dy: number) => void;
  /** The browser released the mouse during play. */
  released: () => void;
}

const radiansPerPixel = 0.0022;

export function createControls(canvas: HTMLCanvasElement, hooks: ControlHooks) {
  const held = new Set<string>();
  const tapped = new Set<string>();
  let yaw = 0;
  let pitch = 0;
  let wheelSteps = 0;
  let selectSlot: LoadoutSlot | null = null;
  let captureRequests = 0;

  const press = (code: string) => {
    held.add(code);
    tapped.add(code);
  };
  const releaseAll = () => {
    held.clear();
    tapped.clear();
    wheelSteps = 0;
    selectSlot = null;
  };

  function capture() {
    captureRequests++;
    if (pointerCaptureDisabled() || document.pointerLockElement === canvas) return;
    // A refused lock (no gesture) leaves the keys working.
    const request = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    request?.catch?.(() => {});
  }

  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' || event.code === 'Tab') event.preventDefault();
    if (event.repeat) return;
    if (hooks.shortcut(event.code === 'Slash' && event.shiftKey ? 'Help' : event.code)) return;
    if (!hooks.playing()) return;
    if (event.code === 'KeyQ') wheelSteps += 1;
    press(event.code);
  });
  window.addEventListener('keyup', (event) => held.delete(event.code));
  window.addEventListener('blur', releaseAll);
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  // Mouse events, not pointer events: they report every button, also a second one while one is held.
  canvas.addEventListener('mousedown', (event) => {
    if (!hooks.playing()) return;
    event.preventDefault();
    // A desktop click that requests capture belongs to the browser, even if it refuses.
    if (!pointerCaptureDisabled() && document.pointerLockElement !== canvas) return capture();
    press(`Mouse${event.button}`);
  });
  window.addEventListener('mouseup', (event) => held.delete(`Mouse${event.button}`));
  window.addEventListener('mousemove', (event) => {
    if (document.pointerLockElement !== canvas || !hooks.playing()) return;
    const scale = radiansPerPixel * hooks.sensitivity();
    yaw -= event.movementX * scale;
    pitch = Math.max(-1.5, Math.min(1.5, pitch - event.movementY * scale));
    hooks.look(event.movementX, event.movementY);
  });
  window.addEventListener(
    'wheel',
    (event) => {
      if (hooks.playing()) wheelSteps += Math.sign(event.deltaY);
    },
    { passive: true }
  );
  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement || !hooks.playing()) return;
    releaseAll();
    hooks.released();
  });

  return {
    /** How often play asked for the mouse, whether or not the browser was allowed to give it. */
    get captureRequests() {
      return captureRequests;
    },
    get yaw() {
      return yaw;
    },
    get pitch() {
      return pitch;
    },
    look(nextYaw: number, nextPitch: number) {
      yaw = nextYaw;
      pitch = Math.max(-1.5, Math.min(1.5, nextPitch));
    },
    selectSlot(slot: LoadoutSlot) {
      selectSlot = slot;
    },
    held: (code: string) => held.has(code) || tapped.has(code),
    releaseAll,
    capture,
    release() {
      releaseAll();
      if (document.pointerLockElement) document.exitPointerLock();
    },
    /** `R` resets the city in the sandbox and reloads in a match. */
    sample(sandbox: boolean): V4PlayerInput {
      const down = (code: string) => held.has(code) || tapped.has(code);
      const axis = (positive: string, negative: string) => (down(positive) ? 1 : 0) - (down(negative) ? 1 : 0);
      const input: V4PlayerInput = {
        ...NEUTRAL_INPUT,
        yaw,
        pitch,
        moveForward: axis('KeyW', 'KeyS'),
        moveRight: axis('KeyD', 'KeyA'),
        jump: down('Space'),
        crouch: down('KeyC') || down('ControlLeft'),
        sprint: down('ShiftLeft') || down('ShiftRight'),
        fire: down('Mouse0'),
        grapple: down('Mouse2'),
        breachCharge: down('KeyG'),
        reload: !sandbox && down('KeyR'),
        resetCity: sandbox && down('KeyR'),
        switchLoadout: down('KeyM'),
        selectSlot,
        wheelSteps,
      };
      tapped.clear();
      wheelSteps = 0;
      selectSlot = null;
      return input;
    },
  };
}
