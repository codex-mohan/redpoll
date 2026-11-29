import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots: Record<string, Root> = {};

/** Renders into a fixed element, reusing one React root per target. */
export function mount(target: string, node: ReactNode): void {
  const element = document.getElementById(target);
  if (!element) return;
  let root = roots[target];
  if (!root) {
    root = createRoot(element);
    roots[target] = root;
  }
  root.render(node);
}

export function unmount(target: string): void {
  const root = roots[target];
  if (!root) return;
  root.unmount();
  delete roots[target];
}
