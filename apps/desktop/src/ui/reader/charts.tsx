import type { ChartSpec } from '@researchbase/domain/document';

/** SVG renderings of synthetic figure specifications. */

const W = 520;
const H = 260;
const M = { l: 52, r: 16, t: 14, b: 40 };
const SERIES_COLORS = ['var(--c-claim)', 'var(--c-question)', 'var(--c-evidence)', 'var(--c-assumption)'];
const SERIES_DASH = ['', '6 4', '2 3', '10 3 2 3'];

function niceTicks(min: number, max: number, n = 5): number[] {
  if (min === max) return [min];
  const span = max - min;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => span / s <= n) ?? mag * 10;
  const start = Math.floor(min / step) * step;
  const out: number[] = [];
  for (let v = start; v <= max + step * 0.001; v += step) out.push(+v.toFixed(6));
  return out;
}

export function Chart({ spec, caption }: { spec: ChartSpec; caption: string }) {
  switch (spec.type) {
    case 'line':
      return <LineChart spec={spec} caption={caption} />;
    case 'bar':
      return <BarChart spec={spec} caption={caption} />;
    case 'diagram':
      return <Diagram spec={spec} caption={caption} />;
  }
}

function LineChart({ spec, caption }: { spec: Extract<ChartSpec, { type: 'line' }>; caption: string }) {
  const xs = spec.series.flatMap((s) => s.points.map((p) => p[0]));
  const ys = spec.series.flatMap((s) => s.points.map((p) => p[1]));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yT = niceTicks(Math.min(...ys) - 2, Math.max(...ys) + 2);
  const yMin = yT[0]!;
  const yMax = yT[yT.length - 1]!;
  const xT = niceTicks(xMin, xMax, 6).filter((v) => v >= xMin && v <= xMax);
  const sx = (v: number) => M.l + ((v - xMin) / (xMax - xMin || 1)) * (W - M.l - M.r);
  const sy = (v: number) => H - M.b - ((v - yMin) / (yMax - yMin || 1)) * (H - M.t - M.b);
  return (
    <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={caption}>
      <g fontFamily="var(--font-ui)" fontSize="10" fill="currentColor">
        {yT.map((v) => (
          <g key={`y${v}`}>
            <line x1={M.l} x2={W - M.r} y1={sy(v)} y2={sy(v)} stroke="currentColor" strokeOpacity={0.12} />
            <text x={M.l - 6} y={sy(v) + 3} textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {xT.map((v) => (
          <text key={`x${v}`} x={sx(v)} y={H - M.b + 14} textAnchor="middle">
            {v}
          </text>
        ))}
        <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} stroke="currentColor" strokeOpacity={0.5} />
        <line x1={M.l} x2={M.l} y1={M.t} y2={H - M.b} stroke="currentColor" strokeOpacity={0.5} />
        <text x={(M.l + W - M.r) / 2} y={H - 8} textAnchor="middle">
          {spec.xLabel}
        </text>
        <text transform={`translate(12 ${(M.t + H - M.b) / 2}) rotate(-90)`} textAnchor="middle">
          {spec.yLabel}
        </text>
        {spec.series.map((s, i) => (
          <g key={s.name}>
            <polyline
              fill="none"
              stroke={SERIES_COLORS[i % 4]}
              strokeWidth={2}
              strokeDasharray={s.dashed ? '6 4' : SERIES_DASH[i % 4]}
              points={s.points.map((p) => `${sx(p[0])},${sy(p[1])}`).join(' ')}
            />
            {s.points.map((p) =>
              i % 2 === 0 ? (
                <circle key={p[0]} cx={sx(p[0])} cy={sy(p[1])} r={2.5} fill={SERIES_COLORS[i % 4]} />
              ) : (
                <rect key={p[0]} x={sx(p[0]) - 2.5} y={sy(p[1]) - 2.5} width={5} height={5} fill={SERIES_COLORS[i % 4]} />
              ),
            )}
          </g>
        ))}
        {spec.series.map((s, i) => (
          <g key={`leg${s.name}`} transform={`translate(${M.l + 8 + i * 190} ${H + 8})`}>
            <line x1={0} x2={22} y1={0} y2={0} stroke={SERIES_COLORS[i % 4]} strokeWidth={2} strokeDasharray={s.dashed ? '6 4' : SERIES_DASH[i % 4]} />
            <text x={28} y={3}>
              {s.name}
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}

function BarChart({ spec, caption }: { spec: Extract<ChartSpec, { type: 'bar' }>; caption: string }) {
  const names = [...new Set(spec.groups.flatMap((g) => g.values.map((v) => v.name)))];
  const vals = spec.groups.flatMap((g) => g.values.map((v) => v.v));
  const yT = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals));
  const yMin = yT[0]!;
  const yMax = yT[yT.length - 1]!;
  const sy = (v: number) => H - M.b - ((v - yMin) / (yMax - yMin || 1)) * (H - M.t - M.b);
  const gw = (W - M.l - M.r) / spec.groups.length;
  const bw = Math.min(42, (gw * 0.7) / names.length);
  return (
    <svg viewBox={`0 0 ${W} ${H + (names.length > 1 ? 18 : 0)}`} role="img" aria-label={caption}>
      <g fontFamily="var(--font-ui)" fontSize="10" fill="currentColor">
        {yT.map((v) => (
          <g key={v}>
            <line x1={M.l} x2={W - M.r} y1={sy(v)} y2={sy(v)} stroke="currentColor" strokeOpacity={v === 0 ? 0.6 : 0.12} />
            <text x={M.l - 6} y={sy(v) + 3} textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        <text transform={`translate(12 ${(M.t + H - M.b) / 2}) rotate(-90)`} textAnchor="middle">
          {spec.yLabel}
        </text>
        {spec.groups.map((g, gi) => {
          const x0 = M.l + gi * gw + (gw - bw * names.length) / 2;
          return (
            <g key={g.label}>
              {g.values.map((v) => {
                const ni = names.indexOf(v.name);
                const y = Math.min(sy(v.v), sy(0));
                const h = Math.abs(sy(v.v) - sy(0));
                return (
                  <g key={v.name}>
                    <rect x={x0 + ni * bw} y={y} width={bw - 3} height={Math.max(1, h)} fill={SERIES_COLORS[ni % 4]} fillOpacity={v.v < 0 ? 0.55 : 0.85} />
                    <text x={x0 + ni * bw + (bw - 3) / 2} y={v.v < 0 ? y + h + 11 : y - 3} textAnchor="middle">
                      {v.v}
                    </text>
                  </g>
                );
              })}
              <text x={M.l + gi * gw + gw / 2} y={H - M.b + 16} textAnchor="middle">
                {g.label}
              </text>
            </g>
          );
        })}
        {names.length > 1 &&
          names.map((n, i) => (
            <g key={n} transform={`translate(${M.l + 8 + i * 150} ${H + 6})`}>
              <rect x={0} y={-6} width={10} height={10} fill={SERIES_COLORS[i % 4]} />
              <text x={16} y={3}>
                {n}
              </text>
            </g>
          ))}
      </g>
    </svg>
  );
}

function Diagram({ spec, caption }: { spec: Extract<ChartSpec, { type: 'diagram' }>; caption: string }) {
  const sx = (v: number) => 20 + (v / 100) * (W - 40);
  const sy = (v: number) => 14 + (v / 100) * (H - 28);
  const nodeW = 96;
  const nodeH = 26;
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const markerId = `arrow-${caption.length}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={caption}>
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="currentColor" />
        </marker>
      </defs>
      <g fontFamily="var(--font-ui)" fontSize="10.5" fill="currentColor">
        {spec.edges.map(([a, b]) => {
          const na = byId.get(a);
          const nb = byId.get(b);
          if (!na || !nb) return null;
          const x1 = sx(na.x);
          const y1 = sy(na.y);
          const x2 = sx(nb.x);
          const y2 = sy(nb.y);
          // Stop the line at the target box edge.
          const dx = x2 - x1;
          const dy = y2 - y1;
          const tx = Math.abs(dx) > 0 ? nodeW / 2 / Math.abs(dx) : Infinity;
          const ty = Math.abs(dy) > 0 ? nodeH / 2 / Math.abs(dy) : Infinity;
          const t = Math.min(tx, ty, 1);
          return <line key={`${a}-${b}`} x1={x1 + dx * t} y1={y1 + dy * t} x2={x2 - dx * t} y2={y2 - dy * t} stroke="currentColor" strokeOpacity={0.7} markerEnd={`url(#${markerId})`} />;
        })}
        {spec.nodes.map((n) => (
          <g key={n.id}>
            <rect x={sx(n.x) - nodeW / 2} y={sy(n.y) - nodeH / 2} width={nodeW} height={nodeH} rx={4} fill="var(--page)" stroke="currentColor" strokeOpacity={0.6} />
            <text x={sx(n.x)} y={sy(n.y) + 3.5} textAnchor="middle">
              {n.label.length > 18 ? `${n.label.slice(0, 17)}…` : n.label}
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}
