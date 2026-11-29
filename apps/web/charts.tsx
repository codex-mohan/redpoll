import { area, curveMonotoneX, line } from "d3-shape";
import { motion, useReducedMotion } from "framer-motion";
import { useId, useMemo, useState } from "react";
import type { BarRow, Bucket, Run, SeriesPoint } from "./types.ts";
import { GridRows } from "./vendor/bklit/grid-lines.tsx";

/**
 * Chart primitives for the Redpoll console. They follow the Bklit UI language:
 * a fine grid, one accent per series, square marks and a single enter motion.
 * Geometry is expressed in a 0–100 viewBox so the plots stay fluid at any width.
 */

type Point = [number, number];

function geometry(values: readonly number[]): Point[] {
  const points = values.length > 1 ? values : [0, 0];
  const max = Math.max(...points);
  const min = Math.min(...points);
  const span = max - min || 1;
  return points.map((value, index) => [
    (index / (points.length - 1)) * 100,
    96 - ((value - min) / span) * 84,
  ]);
}

export function Sparkline({
  values,
  accent = "var(--green)",
}: {
  values: readonly number[];
  accent?: string;
}) {
  const reduce = useReducedMotion();
  const gradient = useId().replace(/:/g, "");
  const paths = useMemo(() => {
    const points = geometry(values);
    return {
      stroke:
        line<Point>()
          .x((p) => p[0])
          .y((p) => p[1])
          .curve(curveMonotoneX)(points) ?? "",
      fill:
        area<Point>()
          .x((p) => p[0])
          .y0(100)
          .y1((p) => p[1])
          .curve(curveMonotoneX)(points) ?? "",
    };
  }, [values]);
  return (
    <svg
      className="spark"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={accent} stopOpacity="0.34" />
          <stop offset="100%" stopColor={accent} stopOpacity="0" />
        </linearGradient>
      </defs>
      <motion.path
        d={paths.fill}
        fill={`url(#${gradient})`}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5, ease: "easeOut" }}
      />
      <motion.path
        d={paths.stroke}
        fill="none"
        stroke={accent}
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
        initial={reduce ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.9, ease: "easeOut" }}
      />
    </svg>
  );
}

function ceiling(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

/**
 * Area plot over ordered replay points. Every point is a real button so the
 * chart is keyboard navigable and opens the matching evidence.
 */
export function AreaChart({
  series,
  format,
  selectedId,
  onSelect,
  locked,
  ariaLabel,
  accent = "var(--amber)",
  marker,
}: {
  series: readonly SeriesPoint[];
  format: (value: number) => string;
  selectedId?: string;
  onSelect: (run: Run) => void;
  locked: boolean;
  ariaLabel: string;
  accent?: string;
  marker?: number;
}) {
  const reduce = useReducedMotion();
  const gradient = useId().replace(/:/g, "");
  const [hovered, setHovered] = useState<string>();
  const data = series;
  const count = data.length;
  const scale = ceiling(Math.max(0, ...data.map(({ value }) => value)));
  const ticks = [scale, scale / 2, 0];
  const position = (index: number) =>
    count <= 1 ? 50 : (index / (count - 1)) * 100;
  const height = (value: number) => 100 - (value / scale) * 100;
  const paths = useMemo(() => {
    const points: Point[] = data.map(({ value }, index) => [
      count <= 1 ? 50 : (index / (count - 1)) * 100,
      100 - (value / scale) * 100,
    ]);
    return {
      stroke:
        line<Point>()
          .x((p) => p[0])
          .y((p) => p[1])
          .curve(curveMonotoneX)(points) ?? "",
      fill:
        area<Point>()
          .x((p) => p[0])
          .y0(100)
          .y1((p) => p[1])
          .curve(curveMonotoneX)(points) ?? "",
    };
  }, [data, count, scale]);
  const gridScale = Object.assign((value: number) => height(value), {
    domain: () => ticks,
  });
  const active =
    data.find(({ id }) => id === (hovered ?? selectedId)) ?? data.at(-1);

  return (
    <fieldset
      className="trend"
      aria-label={ariaLabel}
      style={{ "--series": accent } as React.CSSProperties}
    >
      <div className="trend-plot">
        <div className="trend-scale" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} style={{ top: `${height(tick)}%` }}>
              {format(tick)}
            </span>
          ))}
        </div>
        <div className="trend-canvas">
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--series)" stopOpacity="0.3" />
                <stop
                  offset="100%"
                  stopColor="var(--series)"
                  stopOpacity="0.02"
                />
              </linearGradient>
            </defs>
            <GridRows
              scale={gridScale}
              tickValues={ticks}
              width={100}
              stroke="var(--line)"
              vectorEffect="non-scaling-stroke"
            />
            <motion.path
              d={paths.fill}
              fill={`url(#${gradient})`}
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.45, ease: "easeOut" }}
            />
            {count === 1 ? (
              <motion.rect
                x={48.6}
                y={height(data[0]?.value ?? 0)}
                width={2.8}
                height={100 - height(data[0]?.value ?? 0)}
                fill="var(--series)"
                initial={reduce ? false : { scaleY: 0 }}
                animate={{ scaleY: 1 }}
                style={{ transformBox: "fill-box", transformOrigin: "bottom" }}
                transition={{ duration: 0.4, ease: "easeOut" }}
              />
            ) : (
              <motion.path
                d={paths.stroke}
                fill="none"
                stroke="var(--series)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
                initial={reduce ? false : { pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.9, ease: "easeOut" }}
              />
            )}
          </svg>
          {data.map(({ id, run, value, label, caption }, index) => (
            <motion.button
              key={id}
              type="button"
              className="trend-point"
              style={{
                left: `${position(index)}%`,
                top: `${height(value)}%`,
              }}
              aria-label={`${label}, ${caption}`}
              aria-pressed={selectedId === id}
              disabled={locked}
              title={`${label} · ${caption}`}
              initial={reduce ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: index * 0.02, duration: 0.24 }}
              onFocus={() => setHovered(id)}
              onBlur={() => setHovered(undefined)}
              onMouseEnter={() => setHovered(id)}
              onMouseLeave={() => setHovered(undefined)}
              onClick={() => onSelect(run)}
            >
              <span aria-hidden="true" />
            </motion.button>
          ))}
          {marker !== undefined && (
            <div
              className="trend-marker"
              style={{ top: `${height(marker)}%` }}
              aria-hidden="true"
            >
              <span>median {format(marker)}</span>
            </div>
          )}
        </div>
      </div>
      <div className="trend-axis" aria-hidden="true">
        <span>{data[0]?.stamp ?? ""}</span>
        <span>{data.at(-1)?.stamp ?? ""}</span>
      </div>
      <p className="trend-detail">
        {active ? (
          <>
            <strong>{active.label}</strong>
            {" · "}
            {active.caption}
          </>
        ) : (
          "Select a point to open its evidence."
        )}
      </p>
    </fieldset>
  );
}

/**
 * Vertical histogram over labelled buckets. Real counts, no smoothing, so a
 * distribution cannot be mistaken for a trend.
 */
export function Histogram({
  buckets,
  ariaLabel,
}: {
  buckets: readonly Bucket[];
  ariaLabel: string;
}) {
  const reduce = useReducedMotion();
  const max = Math.max(1, ...buckets.map(({ value }) => value));
  return (
    <ol className="hist" aria-label={ariaLabel}>
      {buckets.map(({ label, value }, index) => (
        <li key={label} title={`${label}: ${value}`}>
          <b>{value}</b>
          <span className="hist-track" aria-hidden="true">
            <motion.i
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: value ? value / max : 0.015 }}
              transition={{
                delay: index * 0.04,
                duration: 0.42,
                ease: "easeOut",
              }}
              style={{ transformOrigin: "bottom" }}
            />
          </span>
          <small>{label}</small>
        </li>
      ))}
    </ol>
  );
}

/**
 * Horizontal ranked bars. Used for stage timings and pass rates, where the
 * label matters more than the axis.
 */
export function BarRows({
  rows,
  format,
  ariaLabel,
}: {
  rows: readonly BarRow[];
  format: (value: number) => string;
  ariaLabel: string;
}) {
  const reduce = useReducedMotion();
  const max = Math.max(1, ...rows.map(({ value }) => value));
  return (
    <ul className="bars" aria-label={ariaLabel}>
      {rows.map(({ id, label, value, detail, tone: rowTone }, index) => (
        <li key={id} className={rowTone}>
          <div className="bar-head">
            <span>{label}</span>
            <b>{format(value)}</b>
          </div>
          <span className="bar-track" aria-hidden="true">
            <motion.i
              initial={reduce ? false : { scaleX: 0 }}
              animate={{ scaleX: value ? value / max : 0.01 }}
              transition={{
                delay: index * 0.05,
                duration: 0.45,
                ease: "easeOut",
              }}
            />
          </span>
          {detail ? <small className="muted">{detail}</small> : null}
        </li>
      ))}
    </ul>
  );
}
