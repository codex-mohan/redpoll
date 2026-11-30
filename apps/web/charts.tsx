import { area, curveMonotoneX, line } from "d3-shape";
import { motion, useReducedMotion } from "framer-motion";
import { useId, useMemo, useState } from "react";
import type { BarRow, Bucket, Run, SeriesPoint } from "./types.ts";
import { DEFAULT_CHART_ENTER_TRANSITION } from "./vendor/bklit/animation.ts";
import { ParentSize } from "./vendor/bklit/chart-parent-size.tsx";
import { GridRows } from "./vendor/bklit/grid-lines.tsx";

/**
 * Chart primitives for the Redpoll console, built on the vendored Bklit UI
 * foundation (`ParentSize`, `GridRows`, `DEFAULT_CHART_ENTER_TRANSITION`):
 * real pixel-space SVG coordinates, a left-to-right `<clipPath>` reveal,
 * horizontal-fade grid rows, and one accent per state.
 */

type Point = [number, number];

export function Sparkline({
  values,
  accent = "var(--green)",
}: {
  values: readonly number[];
  accent?: string;
}) {
  const reduce = useReducedMotion();
  const uid = useId().replace(/:/g, "");
  const gradientId = `spark-grad-${uid}`;
  const clipId = `spark-clip-${uid}`;
  const points = values.length > 1 ? values : [0, 0];
  const max = Math.max(...points);
  const min = Math.min(...points);
  const span = max - min || 1;

  return (
    <div className="spark" aria-hidden="true">
      <ParentSize debounceTime={10}>
        {({ width, height }) => {
          if (width < 8 || height < 8) return null;
          const topY = 4;
          const bottomY = height - 2;
          const spanY = Math.max(1, bottomY - topY);
          const coords: Point[] = points.map((value, index) => [
            (index / (points.length - 1)) * width,
            bottomY - ((value - min) / span) * spanY,
          ]);
          const strokeD =
            line<Point>()
              .x((p) => p[0])
              .y((p) => p[1])
              .curve(curveMonotoneX)(coords) ?? "";
          const fillD =
            area<Point>()
              .x((p) => p[0])
              .y0(height)
              .y1((p) => p[1])
              .curve(curveMonotoneX)(coords) ?? "";
          return (
            <svg
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              aria-hidden="true"
              focusable="false"
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={accent} stopOpacity="0.36" />
                  <stop offset="100%" stopColor={accent} stopOpacity="0" />
                </linearGradient>
                <clipPath id={clipId}>
                  <motion.rect
                    x={0}
                    y={0}
                    height={height}
                    initial={reduce ? false : { width: 0 }}
                    animate={{ width }}
                    transition={DEFAULT_CHART_ENTER_TRANSITION}
                  />
                </clipPath>
              </defs>
              <g clipPath={`url(#${clipId})`}>
                <path d={fillD} fill={`url(#${gradientId})`} />
                <path
                  d={strokeD}
                  fill="none"
                  stroke={accent}
                  strokeWidth={1.75}
                  strokeLinecap="round"
                />
              </g>
            </svg>
          );
        }}
      </ParentSize>
    </div>
  );
}

function ceiling(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

/**
 * Area plot over ordered replay points using Bklit UI's `ParentSize`,
 * `GridRows` with horizontal edge fade, and a shared `<clipPath>` LTR reveal
 * over both the gradient fill and stroke in real pixel coordinates.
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
  const uid = useId().replace(/:/g, "");
  const gradientId = `area-grad-${uid}`;
  const clipId = `area-clip-${uid}`;
  const gridMaskId = `area-grid-mask-${uid}`;
  const gridMaskGradId = `area-grid-grad-${uid}`;
  const [hovered, setHovered] = useState<string>();
  const data = series;
  const count = data.length;
  const scale = ceiling(Math.max(0, ...data.map(({ value }) => value)));
  const ticks = useMemo(() => [scale, scale / 2, 0], [scale]);
  const topPad = 8;
  const bottomPad = 8;
  const xPad = 8;
  const pctY = (value: number) => {
    const clamped = Math.max(0, Math.min(scale, value));
    return 4 + (1 - clamped / scale) * 92;
  };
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
            <span key={tick} style={{ top: `${pctY(tick)}%` }}>
              {format(tick)}
            </span>
          ))}
        </div>
        <div className="trend-canvas">
          <ParentSize debounceTime={10}>
            {({ width: measuredW, height: measuredH }) => {
              const width = measuredW >= 10 ? measuredW : 640;
              const height = measuredH >= 10 ? measuredH : 188;
              const topY = topPad;
              const bottomY = Math.max(topY + 1, height - bottomPad);
              const spanY = bottomY - topY;
              const plotW = Math.max(1, width - xPad * 2);
              const getX = (index: number) =>
                count <= 1 ? width / 2 : xPad + (index / (count - 1)) * plotW;
              const getY = (value: number) =>
                bottomY - (Math.max(0, Math.min(scale, value)) / scale) * spanY;
              const points: Point[] = data.map(({ value }, index) => [
                getX(index),
                getY(value),
              ]);
              const strokeD =
                line<Point>()
                  .x((p) => p[0])
                  .y((p) => p[1])
                  .curve(curveMonotoneX)(points) ?? "";
              const fillD =
                area<Point>()
                  .x((p) => p[0])
                  .y0(bottomY)
                  .y1((p) => p[1])
                  .curve(curveMonotoneX)(points) ?? "";
              const gridScale = Object.assign((v: number) => getY(v), {
                domain: () => ticks,
              });

              return (
                <>
                  <svg
                    width={width}
                    height={height}
                    viewBox={`0 0 ${width} ${height}`}
                    aria-hidden="true"
                    focusable="false"
                  >
                    <defs>
                      <linearGradient
                        id={gradientId}
                        x1="0%"
                        y1="0%"
                        x2="0%"
                        y2="100%"
                      >
                        <stop
                          offset="0%"
                          stopColor="var(--series)"
                          stopOpacity="0.38"
                        />
                        <stop
                          offset="100%"
                          stopColor="var(--series)"
                          stopOpacity="0.0"
                        />
                      </linearGradient>
                      <linearGradient
                        id={gridMaskGradId}
                        x1="0%"
                        y1="0%"
                        x2="100%"
                        y2="0%"
                      >
                        <stop
                          offset="0%"
                          stopColor="white"
                          stopOpacity="0.15"
                        />
                        <stop offset="8%" stopColor="white" stopOpacity="1" />
                        <stop offset="92%" stopColor="white" stopOpacity="1" />
                        <stop
                          offset="100%"
                          stopColor="white"
                          stopOpacity="0.15"
                        />
                      </linearGradient>
                      <mask id={gridMaskId}>
                        <rect
                          x={0}
                          y={0}
                          width={width}
                          height={height}
                          fill={`url(#${gridMaskGradId})`}
                        />
                      </mask>
                      <clipPath id={clipId}>
                        <motion.rect
                          x={0}
                          y={0}
                          height={height}
                          initial={reduce ? false : { width: 0 }}
                          animate={{ width }}
                          transition={DEFAULT_CHART_ENTER_TRANSITION}
                        />
                      </clipPath>
                    </defs>
                    <g mask={`url(#${gridMaskId})`}>
                      <GridRows
                        scale={gridScale}
                        tickValues={ticks}
                        width={width}
                        stroke="var(--line)"
                        strokeDasharray="4,4"
                      />
                    </g>
                    <g clipPath={`url(#${clipId})`}>
                      <path d={fillD} fill={`url(#${gradientId})`} />
                      {count === 1 ? (
                        <rect
                          x={width / 2 - 4}
                          y={getY(data[0]?.value ?? 0)}
                          width={8}
                          height={Math.max(
                            2,
                            bottomY - getY(data[0]?.value ?? 0),
                          )}
                          fill="var(--series)"
                        />
                      ) : (
                        <path
                          d={strokeD}
                          fill="none"
                          stroke="var(--series)"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                    </g>
                  </svg>
                  {data.map(({ id, run, value, label, caption }, index) => (
                    <motion.button
                      key={id}
                      type="button"
                      className="trend-point"
                      style={{
                        left: `${(getX(index) / width) * 100}%`,
                        top: `${(getY(value) / height) * 100}%`,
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
                      style={{ top: `${(getY(marker) / height) * 100}%` }}
                      aria-hidden="true"
                    >
                      <span>median {format(marker)}</span>
                    </div>
                  )}
                </>
              );
            }}
          </ParentSize>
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
