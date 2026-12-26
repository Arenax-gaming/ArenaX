"use client";

import React, { useMemo, useState } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Skeleton } from "@/components/common/PageSkeleton";
import { cn } from "@/lib/utils";
import { ALL_GAMES, useEloHistory, type EloDateRange } from "@/hooks/useEloHistory";
import { EloPoint } from "@/types/user";

const ELO_BASELINE = 1200;

/** Which extreme (if any) an ELO point represents, for custom dot styling (#1490). */
export type EloExtremeKind = "max" | "min" | "normal";

export function getEloExtremeKind(
  elo: number,
  extremes: { maxPoint: EloPoint | null; minPoint: EloPoint | null },
): EloExtremeKind {
  if (extremes.maxPoint && elo === extremes.maxPoint.elo) return "max";
  if (extremes.minPoint && elo === extremes.minPoint.elo) return "min";
  return "normal";
}

const DATE_RANGE_OPTIONS: { value: EloDateRange; label: string }[] = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "season", label: "Last 3 months" },
  { value: "all", label: "All Time" },
];

interface EloChartProps {
  /** Games this player has ELO history for — populates the game dropdown (#1096). */
  games?: string[];
  /** Falls back to the first entry in `games`, or ALL_GAMES if empty. */
  defaultGame?: string;
  /** Used only if the initial fetch hasn't resolved yet — avoids a blank chart on first paint. */
  initialData?: EloPoint[];
}

export function EloChart({ games = [], defaultGame, initialData }: EloChartProps) {
  const [dateRange, setDateRange] = useState<EloDateRange>("30d");
  const [game, setGame] = useState<string>(defaultGame ?? (games[0] ?? ALL_GAMES));

  const { data, isLoading, isFetching } = useEloHistory(game, games, dateRange);
  const points = data ?? initialData ?? [];

  const yDomain = useMemo((): [number, number] => {
    if (points.length === 0) return [ELO_BASELINE - 200, ELO_BASELINE + 200];
    const values = points.map((p) => p.elo);
    const min = Math.min(...values, ELO_BASELINE);
    const max = Math.max(...values, ELO_BASELINE);
    const pad = Math.max(40, Math.round((max - min) * 0.1));
    return [min - pad, max + pad];
  }, [points]);

  const extremes = useMemo(() => {
    if (points.length === 0) return { maxPoint: null, minPoint: null };
    let maxPoint = points[0];
    let minPoint = points[0];
    for (const point of points) {
      if (point.elo > maxPoint.elo) maxPoint = point;
      if (point.elo < minPoint.elo) minPoint = point;
    }
    return { maxPoint, minPoint };
  }, [points]);

  const formatDate = (value: string) =>
    new Date(value).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });

  const chartDescription =
    points.length === 0 || !extremes.maxPoint || !extremes.minPoint
      ? "ELO history chart. No data available."
      : `ELO history chart showing ${points.length} ${points.length === 1 ? "point" : "points"} ` +
        `from ${formatDate(points[0].date)} to ${formatDate(points[points.length - 1].date)}. ` +
        `Highest ELO ${extremes.maxPoint.elo} on ${formatDate(extremes.maxPoint.date)}; ` +
        `lowest ELO ${extremes.minPoint.elo} on ${formatDate(extremes.minPoint.date)}.`;

  // Custom dots (#1490): highest/lowest points get distinct, larger markers.
  const renderEloDot = (props: { cx?: number; cy?: number; payload?: EloPoint }) => {
    const { cx, cy, payload } = props;
    if (typeof cx !== "number" || typeof cy !== "number" || !payload) return null;
    const kind = getEloExtremeKind(payload.elo, extremes);
    const isMax = kind === "max";
    const isMin = kind === "min";
    const key = `${payload.date}-${payload.elo}`;
    if (isMax || isMin) {
      return (
        <g key={key} className={isMax ? "elo-dot-max" : "elo-dot-min"}>
          <circle
            cx={cx}
            cy={cy}
            r={7}
            fill="none"
            stroke={isMax ? "#16a34a" : "#dc2626"}
            strokeWidth={2}
          />
          <circle cx={cx} cy={cy} r={3.5} fill={isMax ? "#16a34a" : "#dc2626"} />
        </g>
      );
    }
    return <circle key={key} cx={cx} cy={cy} r={4} fill="hsl(var(--primary))" />;
  };

  return (
    <Card className="col-span-1 lg:col-span-2">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="text-lg font-semibold">Elo Progress</CardTitle>

        <div className="flex flex-wrap items-center gap-2">
          {/* Date range picker (#1096) */}
          <div
            role="group"
            aria-label="Date range"
            className="flex overflow-hidden rounded-md border border-border text-xs"
          >
            {DATE_RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setDateRange(opt.value)}
                aria-pressed={dateRange === opt.value}
                className={cn(
                  "px-2.5 py-1.5 transition-colors",
                  dateRange === opt.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-background text-muted-foreground hover:bg-muted",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Game filter (#1096) */}
          <select
            aria-label="Filter by game"
            value={game}
            onChange={(e) => setGame(e.target.value)}
            className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
          >
            <option value={ALL_GAMES}>All Games</option>
            {games.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
      </CardHeader>
      <CardContent>
        <div
          className="relative h-[300px] w-full mt-4"
          role="img"
          aria-label={chartDescription}
        >
          {/* Skeleton overlay while a filter change is loading — never a blank chart (#1096) */}
          {isFetching && (
            <div
              className="absolute inset-0 z-10 flex items-center justify-center bg-background/60"
              aria-live="polite"
              aria-busy="true"
            >
              <Skeleton className="h-[260px] w-[95%] rounded-lg" />
            </div>
          )}

          {isLoading && points.length === 0 ? null : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={points}
                margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke="hsl(var(--muted-foreground) / 0.2)"
                />
                <XAxis
                  dataKey="date"
                  stroke="hsl(var(--muted-foreground))"
                  fontSize={12}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(str) => {
                    const date = new Date(str);
                    return date.toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    });
                  }}
                />
                <YAxis
                  stroke="hsl(var(--muted-foreground))"
                  fontSize={12}
                  tickLine={false}
                  axisLine={false}
                  domain={yDomain}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "var(--radius)",
                  }}
                  labelStyle={{ color: "hsl(var(--foreground))", fontWeight: "bold" }}
                  itemStyle={{ color: "hsl(var(--primary))" }}
                  labelFormatter={(label) => {
                    const date = new Date(label);
                    return date.toLocaleDateString("en-US", {
                      month: "long",
                      day: "numeric",
                      year: "numeric",
                    });
                  }}
                  formatter={(value: number | undefined) => [value ?? 0, "Elo"]}
                />
                <ReferenceLine
                  y={ELO_BASELINE}
                  stroke="hsl(var(--muted-foreground))"
                  strokeDasharray="4 4"
                  label={{
                    value: `Baseline (${ELO_BASELINE})`,
                    position: "insideTopLeft",
                    fill: "hsl(var(--muted-foreground))",
                    fontSize: 11,
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="elo"
                  stroke="hsl(var(--primary))"
                  strokeWidth={3}
                  dot={renderEloDot}
                  activeDot={{ r: 6, strokeWidth: 0 }}
                  animationDuration={1500}
                  isAnimationActive={!isFetching}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Screen-reader data table fallback (#1490): same points the chart plots. */}
        <table className="sr-only">
          <caption>ELO history data</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">ELO</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={`${point.date}-${point.elo}`}>
                <td>{formatDate(point.date)}</td>
                <td>{point.elo}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
