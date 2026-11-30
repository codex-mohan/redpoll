import type { Run } from "../runtime/replay.ts";

export type { Run };

export type Names = Record<string, string>;

export type StatusSpec = readonly [
  status: string,
  label: string,
  tone: string,
  color: string,
];

export type StageId = "compare" | "plan" | "before" | "after" | "verdict";

export type StageSpec = readonly [id: StageId, label: string, legacy: RegExp];

export type StatusTone =
  | "tone-break"
  | "tone-pass"
  | "tone-inconclusive"
  | "tone-stopped"
  | "tone-live";

export type SeriesPoint = {
  id: string;
  run: Run;
  value: number;
  label: string;
  caption: string;
  stamp: string;
  /** Repository, or sandbox provider, the run belongs to. */
  identity: string;
  /** Accent reserved for that identity. */
  accent: string;
};

export type BarRow = {
  id: string;
  label: string;
  value: number;
  detail?: string;
  tone?: StatusTone;
};

export type Bucket = { label: string; value: number };

export type PickRun = (run: Run) => void;

export type Metrics = {
  done: Run[];
  durations: number[];
  breaks: number;
  rate: number | undefined;
  median: number | undefined;
  p95: number | undefined;
  planned: number;
  modelled: number;
  cached: number;
  tokens: number;
};
