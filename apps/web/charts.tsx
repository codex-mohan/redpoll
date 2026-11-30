import { area, curveMonotoneX, line } from "d3-shape";
import { motion, useReducedMotion } from "framer-motion";
import { useId, useMemo, useRef, useState } from "react";
import { tone } from "./metrics.ts";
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
  const previous = useRef<ReadonlySet<string>>(new Set());
  const data = series;
  const count = data.length;
  const signature = data.map(({ id }) => id).join("|");
  const entering = new Set(
    data.filter(({ id }) => !previous.current.has(id)).map(({ id }) => id),
  );
  previous.current = new Set(data.map(({ id }) => id));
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
  const identities = useMemo(() => {
    const totals = new Map<string, { accent: string; runs: number }>();
    for (const point of data) {
      const entry = totals.get(point.identity);
      if (entry) entry.runs += 1;
      else totals.set(point.identity, { accent: point.accent, runs: 1 });
    }
    return [...totals].map(([name, value]) => ({ name, ...value }));
  }, [data]);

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
              const tipIndex = data.findIndex(({ id }) => id === hovered);
              const tip = tipIndex < 0 ? undefined : data[tipIndex];
              const tipRatio =
                count <= 1 ? 0.5 : Math.max(0, tipIndex) / (count - 1);
              const tipY = tip ? (getY(tip.value) / height) * 100 : 0;
              // The card is ~116 px tall: place it above only when that fits.
              const tipAbove = tip ? getY(tip.value) >= 128 : true;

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
                      <motion.path
                        key={`fill-${signature}`}
                        d={fillD}
                        fill={`url(#${gradientId})`}
                        initial={reduce ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{
                          duration: reduce ? 0 : 0.35,
                          ease: "easeOut",
                        }}
                      />
                      {count === 1 ? (
                        <motion.rect
                          key={`bar-${signature}`}
                          x={width / 2 - 4}
                          y={getY(data[0]?.value ?? 0)}
                          width={8}
                          height={Math.max(
                            2,
                            bottomY - getY(data[0]?.value ?? 0),
                          )}
                          fill="var(--series)"
                          initial={reduce ? false : { opacity: 0 }}
                          animate={{ opacity: 1 }}
                          transition={{ duration: reduce ? 0 : 0.35 }}
                        />
                      ) : (
                        <motion.path
                          key={`line-${signature}`}
                          d={strokeD}
                          fill="none"
                          stroke="var(--series)"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          initial={
                            reduce ? false : { pathLength: 0, opacity: 0.4 }
                          }
                          animate={{ pathLength: 1, opacity: 1 }}
                          transition={{
                            duration: reduce ? 0 : 0.4,
                            ease: "easeOut",
                          }}
                        />
                      )}
                    </g>
                  </svg>
                  {data.map(
                    (
                      { id, run, value, label, caption, identity, accent: own },
                      index,
                    ) => (
                      <motion.button
                        key={id}
                        type="button"
                        className="trend-point"
                        style={
                          {
                            left: `${(getX(index) / width) * 100}%`,
                            top: `${(getY(value) / height) * 100}%`,
                            "--point": own,
                          } as React.CSSProperties
                        }
                        aria-label={`${identity}, ${label}, ${caption}`}
                        aria-pressed={selectedId === id}
                        disabled={locked}
                        initial={
                          reduce || !entering.has(id)
                            ? false
                            : { opacity: 0, scale: 0.4 }
                        }
                        animate={
                          reduce
                            ? { opacity: 1, scale: 1 }
                            : {
                                left: `${(getX(index) / width) * 100}%`,
                                top: `${(getY(value) / height) * 100}%`,
                                opacity: 1,
                                scale: 1,
                              }
                        }
                        transition={
                          reduce
                            ? { duration: 0 }
                            : {
                                left: { duration: 0.35, ease: "easeOut" },
                                top: { duration: 0.35, ease: "easeOut" },
                                opacity: { duration: 0.35 },
                                scale: { duration: 0.3 },
                              }
                        }
                        onFocus={() => setHovered(id)}
                        onBlur={() => setHovered(undefined)}
                        onMouseEnter={() => setHovered(id)}
                        onMouseLeave={() => setHovered(undefined)}
                        onClick={() => onSelect(run)}
                      >
                        <span aria-hidden="true" />
                      </motion.button>
                    ),
                  )}
                  {tip && (
                    <motion.div
                      key={`tip-${tip.id}`}
                      className="trend-tip"
                      data-side={
                        tipRatio < 0.2
                          ? "start"
                          : tipRatio > 0.8
                            ? "end"
                            : "center"
                      }
                      data-vertical={tipAbove ? "above" : "below"}
                      style={
                        {
                          left: `${(getX(Math.max(0, tipIndex)) / width) * 100}%`,
                          top: `${tipY}%`,
                          "--point": tip.accent,
                        } as React.CSSProperties
                      }
                      initial={reduce ? false : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{
                        duration: reduce ? 0 : 0.14,
                        ease: "easeOut",
                      }}
                      aria-hidden="true"
                    >
                      <span className="trend-tip-head">
                        <span className="trend-swatch" />
                        <b>{tip.identity}</b>
                      </span>
                      <span className="trend-tip-row">{tip.label}</span>
                      <span
                        className={`trend-tip-verdict ${tone(tip.run.status)}`}
                      >
                        {tip.run.status}
                      </span>
                      <span className="trend-tip-row tnum">
                        {format(tip.value)} · {tip.stamp}
                      </span>
                      {tip.run.changes && (
                        <span className="trend-tip-fields">
                          <span className="red">
                            − {tip.run.changes.removed.join(", ") || "none"}
                          </span>
                          <span className="green">
                            + {tip.run.changes.added.join(", ") || "none"}
                          </span>
                        </span>
                      )}
                      <span className="trend-tip-hint">
                        Select to open evidence
                      </span>
                    </motion.div>
                  )}
                  {marker !== undefined && (
                    <motion.div
                      className="trend-marker"
                      initial={false}
                      style={{
                        top: `${(getY(marker) / height) * 100}%`,
                      }}
                      animate={
                        reduce
                          ? undefined
                          : { top: `${(getY(marker) / height) * 100}%` }
                      }
                      transition={{ duration: 0.12, ease: "easeOut" }}
                      aria-hidden="true"
                    >
                      <span>median {format(marker)}</span>
                    </motion.div>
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
      {identities.length > 1 && (
        <ul className="trend-legend" aria-label="Ranked points by repository">
          {identities.map(({ name, accent: own, runs }) => (
            <li key={name}>
              <span
                className="trend-swatch"
                style={{ "--point": own } as React.CSSProperties}
                aria-hidden="true"
              />
              <span className="trend-legend-name">{name}</span>
              <span className="trend-legend-count">
                {runs} {runs === 1 ? "replay" : "replays"}
              </span>
            </li>
          ))}
        </ul>
      )}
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
          <motion.b
            key={value}
            initial={reduce ? false : { opacity: 0.4, y: -2 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reduce ? 0 : 0.3 }}
          >
            {value}
          </motion.b>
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
            <motion.b
              key={`${id}-${value}`}
              initial={reduce ? false : { opacity: 0.4, y: -2 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reduce ? 0 : 0.3 }}
            >
              {format(value)}
            </motion.b>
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
