const key = "redpoll.prefs";
let motionPreference = "auto";

export function motionMode() {
  return motionPreference === "reduce" ? "always" : "user";
}

export function loadPreferences() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    stored = {};
  }
  motionPreference = stored.motion === "reduce" ? "reduce" : "auto";
  apply(stored);
  return stored;
}

export function savePreferences(patch) {
  const next = { ...load(), ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* storage disabled: preferences stay in memory for this session */
  }
  if (patch.motion) motionPreference = patch.motion;
  apply(next);
  return next;
}

function load() {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

function apply({ motion, density, decor }) {
  const root = document.documentElement;
  root.dataset.motion = motion === "reduce" ? "reduce" : "auto";
  root.dataset.density = density === "compact" ? "compact" : "comfortable";
  root.dataset.decor = decor === "off" ? "off" : "on";
}
