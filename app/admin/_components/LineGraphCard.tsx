'use client';

import { useEffect, useRef, useState } from 'react';
import { formatAmountDown2 } from '@/lib/numberFormat';

export type DailyPoint = { day: string; value: number };
const CHART_Y_INTERVAL = 5000;

export function LineGraphCard({
  title,
  subtitle,
  points,
  stroke,
}: {
  title: string;
  subtitle?: string;
  points: DailyPoint[];
  stroke: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useEffect(() => {
    const node = container.current;
    if (!node || !window.ResizeObserver) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next > 0) setWidth(Math.max(270, next));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const height = width < 500 ? 212 : 260;
  const values = points.map((p) => p.value);
  const maxValue = Math.max(1, ...values);
  const minValue = Math.min(0, ...values);
  const step = Math.max(1, Math.ceil((maxValue - minValue) / (CHART_Y_INTERVAL * 5))) * CHART_Y_INTERVAL;
  const axisMax = Math.ceil(maxValue / step) * step;
  const axisMin = Math.floor(minValue / step) * step;
  const labelSize = Math.max(formatAmountDown2(axisMax).length, formatAmountDown2(axisMin).length);
  const padding = { top: 20, right: 25, bottom: 36, left: 18 + labelSize * 7 };
  const chartW = width - padding.left - padding.right;
  const chartH = height - padding.top - padding.bottom;

  const xOf = (idx: number) =>
    points.length <= 1 ? padding.left + chartW / 2 : padding.left + (idx / (points.length - 1)) * chartW;
  const yOf = (value: number) => padding.top + ((axisMax - value) / (axisMax - axisMin)) * chartH;

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${xOf(idx).toFixed(1)} ${yOf(p.value).toFixed(1)}`)
    .join(' ');
  const areaPath = points.length
    ? `${linePath} L ${xOf(points.length - 1).toFixed(1)} ${yOf(0).toFixed(1)} L ${xOf(0).toFixed(1)} ${yOf(0).toFixed(1)} Z`
    : '';

  const yTicks = Array.from({ length: (axisMax - axisMin) / step + 1 }, (_, idx) => {
    const value = axisMin + idx * step;
    return { value, y: yOf(value) };
  });

  const intervals = Math.max(1, Math.min(8, points.length - 1, Math.floor(chartW / 54)));
  const dateLabels = new Set(
    Array.from({ length: intervals + 1 }, (_, i) => Math.round((i * (points.length - 1)) / intervals)),
  );
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const peak = points.reduce(
    (prev, cur) => (cur.value > prev.value ? cur : prev),
    points[0] ?? { day: '-', value: 0 },
  );
  const hoverZones = points.map((point, idx) => {
    const x = xOf(idx);
    const prevX = idx > 0 ? xOf(idx - 1) : padding.left;
    const nextX = idx < points.length - 1 ? xOf(idx + 1) : padding.left + chartW;
    const left = idx === 0 ? padding.left : (prevX + x) / 2;
    const right = idx === points.length - 1 ? padding.left + chartW : (x + nextX) / 2;
    return { point, left, width: Math.max(0, right - left) };
  });

  return (
    <div className="rounded-3xl border border-white/10 bg-white/5 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold text-white">{title}</h3>
          {subtitle ? <p className="text-xs text-white/60 [text-wrap:balance]">{subtitle}</p> : null}
        </div>
        <div className="text-xs text-white/70 sm:text-right">
          <p>区间合计：¥{formatAmountDown2(total)}</p>
          <p>
            峰值：¥{formatAmountDown2(peak.value)}（{peak.day}）
          </p>
        </div>
      </div>

      <div ref={container} className="overflow-x-auto">
        <svg viewBox={`0 0 ${width} ${height}`} className="admin-plot w-full">
          <defs>
            <linearGradient id={`grad-${title}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.32" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0" />
            </linearGradient>
          </defs>

          <rect x="0" y="0" width={width} height={height} rx="18" fill="rgba(255,255,255,0.01)" />

          {yTicks.map((tick, index) => (
            <g key={`y-${title}-${index}`}>
              <line
                x1={padding.left}
                y1={tick.y}
                x2={padding.left + chartW}
                y2={tick.y}
                stroke="rgba(255,255,255,0.10)"
                strokeWidth="1"
              />
              <text
                x={padding.left - 8}
                y={tick.y + 4}
                textAnchor="end"
                fontSize="11"
                fill="rgba(255,255,255,0.6)"
              >
                {formatAmountDown2(tick.value)}
              </text>
            </g>
          ))}

          {points.length > 0 ? (
            <>
              <path d={areaPath} fill={`url(#grad-${title})`} />
              <path d={linePath} fill="none" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" />
              {points.map((point, idx) => (
                <g key={`dot-${title}-${point.day}`}>
                  <circle
                    cx={xOf(idx)}
                    cy={yOf(point.value)}
                    r="2.4"
                    fill={stroke}
                    stroke="rgba(0,0,0,0.35)"
                    strokeWidth="1"
                  />
                  {dateLabels.has(idx) && (
                    <text
                      x={xOf(idx)}
                      y={padding.top + chartH + 18}
                      textAnchor="middle"
                      fontSize="11"
                      fill="rgba(255,255,255,0.65)"
                    >
                      {point.day.slice(5)}
                    </text>
                  )}
                </g>
              ))}

              {hoverZones.map(({ point, left, width }, idx) => {
                const x = xOf(idx);
                const y = yOf(point.value);
                const tooltipText = `${point.day} · ¥${formatAmountDown2(point.value)}`;
                const tooltipW = Math.min(168, chartW);
                const tooltipH = 42;
                const tooltipX = Math.min(
                  Math.max(x - tooltipW / 2, padding.left),
                  padding.left + chartW - tooltipW,
                );
                const tooltipY = Math.max(6, y - tooltipH - 10);

                return (
                  <g key={`hover-${title}-${point.day}`} className="group">
                    <title>{tooltipText}</title>

                    {/* hover capture zone */}
                    <rect x={left} y={padding.top} width={width} height={chartH} fill="rgba(0,0,0,0)" />

                    {/* crosshair */}
                    <line
                      x1={x}
                      y1={padding.top}
                      x2={x}
                      y2={padding.top + chartH}
                      stroke="rgba(255,255,255,0.35)"
                      strokeWidth="1"
                      strokeDasharray="4 4"
                      className="opacity-0 transition-opacity group-hover:opacity-100"
                      pointerEvents="none"
                    />
                    <line
                      x1={padding.left}
                      y1={y}
                      x2={padding.left + chartW}
                      y2={y}
                      stroke="rgba(255,255,255,0.22)"
                      strokeWidth="1"
                      strokeDasharray="4 4"
                      className="opacity-0 transition-opacity group-hover:opacity-100"
                      pointerEvents="none"
                    />

                    {/* highlight point */}
                    <circle
                      cx={x}
                      cy={y}
                      r="5.5"
                      fill="rgba(255,255,255,0.08)"
                      stroke={stroke}
                      strokeWidth="2"
                      className="opacity-0 transition-opacity group-hover:opacity-100"
                      pointerEvents="none"
                    />
                    <circle
                      cx={x}
                      cy={y}
                      r="2.8"
                      fill={stroke}
                      className="opacity-0 transition-opacity group-hover:opacity-100"
                      pointerEvents="none"
                    />

                    {/* tooltip */}
                    <g className="opacity-0 transition-opacity group-hover:opacity-100" pointerEvents="none">
                      <rect
                        x={tooltipX}
                        y={tooltipY}
                        width={tooltipW}
                        height={tooltipH}
                        rx="10"
                        fill="rgba(8,10,15,0.92)"
                        stroke="rgba(255,255,255,0.18)"
                        strokeWidth="1"
                      />
                      <text x={tooltipX + 10} y={tooltipY + 18} fontSize="11" fill="rgba(255,255,255,0.72)">
                        {point.day}
                      </text>
                      <text x={tooltipX + 10} y={tooltipY + 33} fontSize="13" fill="#ffffff" fontWeight="700">
                        ¥{formatAmountDown2(point.value)}
                      </text>
                    </g>
                  </g>
                );
              })}
            </>
          ) : null}
        </svg>
      </div>
    </div>
  );
}
