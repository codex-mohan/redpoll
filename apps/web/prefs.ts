export type MotionPreference = "auto" | "reduce";
export type DensityPreference = "comfortable" | "compact";
export type DecorPreference = "on" | "off";
/** How fast the console walks a recorded replay, in milliseconds per event. */
export type PacePreference = "fast" | "normal" | "slow" | "step" | "instant";

const paceSteps: Record<PacePreference, number> = {
  fast: 300,
  normal: 600,
  slow: 1200,
  step: 2500,
  instant: 0,
};

export type Preferences = {
  motion?: MotionPreference;
  density?: DensityPreference;
  decor?: DecorPreference;
  pace?: PacePreference;
  scenario?: string;
};

const key = "redpoll.prefs";
let motionPreference: MotionPreference = "auto";
let pacePreference: PacePreference = "normal";

/** Milliseconds between revealed recorded events; 0 shows the whole run at once. */
export function paceStep(): number {
  return paceSteps[pacePreference];
}

export function motionMode(): "always" | "user" {
  return motionPreference === "reduce" ? "always" : "user";
}

function read(): Preferences {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Preferences) : {};
  } catch {
    return {};
  }
}

function apply({ motion, density, decor }: Preferences): void {
  const root = document.documentElement;
  root.dataset.motion = motion === "reduce" ? "reduce" : "auto";
  root.dataset.density = density === "compact" ? "compact" : "comfortable";
  root.dataset.decor = decor === "off" ? "off" : "on";
}

export function loadPreferences(): Preferences {
  const stored = read();
  motionPreference = stored.motion === "reduce" ? "reduce" : "auto";
  pacePreference =
    stored.pace && stored.pace in paceSteps ? stored.pace : "normal";
  apply(stored);
  return stored;
}

export function savePreferences(patch: Preferences): Preferences {
  const next = { ...read(), ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* storage disabled: preferences stay in memory for this session */
  }
  if (patch.motion) motionPreference = patch.motion;
  if (patch.pace && patch.pace in paceSteps) pacePreference = patch.pace;
  apply(next);
  return next;
}
