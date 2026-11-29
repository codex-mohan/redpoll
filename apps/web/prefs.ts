export type MotionPreference = "auto" | "reduce";
export type DensityPreference = "comfortable" | "compact";
export type DecorPreference = "on" | "off";

export type Preferences = {
  motion?: MotionPreference;
  density?: DensityPreference;
  decor?: DecorPreference;
  scenario?: string;
};

const key = "redpoll.prefs";
let motionPreference: MotionPreference = "auto";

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
  apply(next);
  return next;
}
