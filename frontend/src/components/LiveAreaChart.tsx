import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useEffect, useRef, useState } from 'react';

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

export type AreaSeries = {
  name: string;
  data: { time: string; value: number }[];
  color?: string;
  dashed?: boolean;
};

type Props = {
  series: AreaSeries[];
  yFormatter?: (v: number) => string;
  tooltipFormatter?: (params: { seriesName: string; value: number; time: string }[]) => string;
  live?: boolean;
  height?: number;
  windowOptions?: { label: string; ms: number }[];
};

const DEFAULT_WINDOWS = [
  { label: '30m', ms: 30 * 60_000 },
  { label: '1h', ms: 60 * 60_000 },
  { label: '3h', ms: 3 * 60 * 60_000 },
  { label: '6h', ms: 6 * 60 * 60_000 },
];

const CSS_VAR_CACHE: Record<string, string> = {};
function cssVar(name: string): string {
  if (CSS_VAR_CACHE[name]) return CSS_VAR_CACHE[name];
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  CSS_VAR_CACHE[name] = v || '#888';
  return CSS_VAR_CACHE[name];
}

export function LiveAreaChart({ series, yFormatter, tooltipFormatter, live, height = 180, windowOptions }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [windowIdx, setWindowIdx] = useState(0);
  const windows = windowOptions || DEFAULT_WINDOWS;

  useEffect(() => {
    if (!ref.current) return;
    const c = echarts.init(ref.current);
    chartRef.current = c;
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(ref.current);
    return () => { ro.disconnect(); c.dispose(); chartRef.current = null; };
  }, []);

  useEffect(() => {
    const c = chartRef.current;
    if (!c) return;

    const now = Date.now();
    const windowMs = windows[windowIdx].ms;
    const minTime = now - windowMs;

    const accent = cssVar('--accent');
    const muted = cssVar('--muted');
    const border = cssVar('--border');
    const surface = cssVar('--surface');

    const defaultColors = [accent, muted, '#f59e0b', '#8b5cf6'];

    const option: echarts.EChartsCoreOption = {
      backgroundColor: 'transparent',
      animation: true,
      animationDuration: 800,
      animationEasing: 'cubicInOut',
      grid: { left: 48, right: 16, top: 12, bottom: 28 },
      xAxis: {
        type: 'time',
        min: minTime,
        max: now,
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: muted,
          fontSize: 10,
          fontFamily: 'var(--font-mono)',
          formatter: (val: number) => {
            const d = new Date(val);
            const hh = String(d.getHours()).padStart(2, '0');
            const mm = String(d.getMinutes()).padStart(2, '0');
            return `${hh}:${mm}`;
          },
        },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: border, type: 'dashed', width: 0.5 } },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: muted,
          fontSize: 9,
          fontFamily: 'var(--font-mono)',
          formatter: yFormatter || ((v: number) => String(v)),
        },
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: surface,
        borderColor: border,
        textStyle: { fontSize: 11, fontFamily: 'inherit' },
        formatter: tooltipFormatter
          ? (params: unknown) => {
              const arr = (Array.isArray(params) ? params : [params]) as { seriesName: string; value: [number, number] }[];
              return tooltipFormatter(arr.map((p) => ({ seriesName: p.seriesName, value: p.value[1], time: new Date(p.value[0]).toISOString() })));
            }
          : undefined,
      },
      series: series.map((s, i) => {
        const color = s.color || defaultColors[i % defaultColors.length];
        const filtered = s.data
          .filter((d) => new Date(d.time).getTime() >= minTime)
          .map((d) => [new Date(d.time).getTime(), d.value]);
        return {
          name: s.name,
          type: 'line',
          smooth: 0.4,
          symbol: 'circle',
          symbolSize: 4,
          showSymbol: false,
          emphasis: { focus: 'series', itemStyle: { borderWidth: 2 } },
          lineStyle: { width: 2, color, type: s.dashed ? 'dashed' : 'solid' },
          itemStyle: { color },
          areaStyle: s.dashed ? undefined : {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: color + '40' },
              { offset: 1, color: color + '05' },
            ]),
          },
          data: filtered,
        };
      }),
    };

    c.setOption(option, { notMerge: true });
  }, [series, windowIdx, windows, yFormatter, tooltipFormatter]);

  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => {
      const c = chartRef.current;
      if (!c) return;
      const now = Date.now();
      const windowMs = windows[windowIdx].ms;
      c.setOption({ xAxis: { min: now - windowMs, max: now } });
    }, 5_000);
    return () => clearInterval(id);
  }, [live, windowIdx, windows]);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
        <div style={{ display: 'flex', gap: 2 }}>
          {windows.map((opt, i) => (
            <button key={opt.label} onClick={() => setWindowIdx(i)} style={{ padding: '2px 8px', fontSize: 11, borderRadius: 4, border: '1px solid var(--border)', background: i === windowIdx ? 'var(--accent)' : 'transparent', color: i === windowIdx ? '#fff' : 'var(--muted)', cursor: 'pointer', fontFamily: 'var(--font-mono)' }}>{opt.label}</button>
          ))}
        </div>
      </div>
      <div ref={ref} style={{ width: '100%', height }} />
    </div>
  );
}
