import { createRoot } from "react-dom/client";

const roots = {};

/** Renders into a fixed element, reusing one React root per target. */
export function mount(target, node) {
  const element = document.getElementById(target);
  if (!element) return;
  let root = roots[target];
  if (!root) {
    root = createRoot(element);
    roots[target] = root;
  }
  root.render(node);
}

export function unmount(target) {
  const root = roots[target];
  if (!root) return;
  root.unmount();
  delete roots[target];
}
