/**
 * Self-contained HTML report. No external fonts, scripts, or images: the file
 * is meant to be attached to a PR, opened from disk, or hosted on Pages as-is.
 */

const PALETTE = ['#d8a75b', '#8a6f45', '#6f7f8c', '#4a5a68', '#a58e6d', '#7d6a52'];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function num(value) {
  return Number(value || 0).toLocaleString('en-US');
}

function pct(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`;
}

function barRows(rows, max) {
  const peak = max || Math.max(1, ...rows.map((r) => r.tokens));
  return rows
    .map((row, i) => {
      const width = Math.max(0.6, (row.tokens / peak) * 100);
      const color = PALETTE[i % PALETTE.length];
      return `<div class="barrow">
        <span class="barlabel">${escapeHtml(row.label)}</span>
        <span class="bartrack"><span class="barfill" style="width:${width.toFixed(2)}%;background:${color}"></span></span>
        <span class="barvalue">${num(row.tokens)}<em>${pct(row.share)}</em></span>
      </div>`;
    })
    .join('\n');
}

function sparkline(values, width = 860, height = 150) {
  if (!values || values.length < 2) {
    return `<svg class="spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="empty growth curve"></svg>`;
  }
  const max = Math.max(...values);
  const step = width / (values.length - 1);
  const points = values.map((v, i) => [i * step, height - (v / max) * (height - 18) - 6]);
  const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;
  const last = points[points.length - 1];
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none" role="img" aria-label="cumulative context growth">
    <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#d8a75b" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#d8a75b" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${area}" fill="url(#fill)"/>
    <path d="${line}" fill="none" stroke="#d8a75b" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.4" fill="#f3d9a8"/>
  </svg>`;
}

function table(headers, rows, emptyText = 'none') {
  if (!rows.length) return `<p class="empty">${escapeHtml(emptyText)}</p>`;
  const head = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const body = rows
    .map((cells) => `<tr>${cells.map((c, i) => `<td class="${i === 0 ? 'first' : ''}">${c}</td>`).join('')}</tr>`)
    .join('\n');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function budgetBadge(budget) {
  if (!budget) return `<span class="badge muted">no budget set</span>`;
  const map = { ok: ['ok', 'within budget'], tight: ['warn', 'tight'], over: ['bad', 'over budget'] };
  const [cls, label] = map[budget.status] || ['muted', budget.status];
  return `<span class="badge ${cls}">${label} · ${pct(budget.pct)}</span>`;
}

/**
 * @param {{analysis: object, meta: object}} input
 * @returns {string} full HTML document
 */
export function renderHtml({ analysis, meta }) {
  const a = analysis;
  const t = a.totals;

  const roleBars = barRows(a.byRole);
  const kindBars = barRows(a.byKind);
  const toolBars = a.byTool.length ? barRows(a.byTool) : '<p class="empty">no tool calls in this transcript</p>';

  const heaviest = a.heaviest.map((row) => [
    `<span class="idx">#${row.index}</span>`,
    `<span class="tag">${escapeHtml(row.role)}</span>`,
    `<span class="label">${escapeHtml(row.label)}</span>`,
    `<span class="mono">${num(row.tokens)}</span>`,
    `<span class="mono dim">${pct(row.share)}</span>`,
    `<span class="preview">${escapeHtml(row.preview)}</span>`
  ]);

  const dupes = a.duplicates.map((d) => [
    `<span class="mono dim">${escapeHtml(d.hash)}</span>`,
    `<span class="mono">${d.count}×</span>`,
    `<span class="mono">${num(d.wasted)}</span>`,
    `<span class="mono dim">${pct(d.share)}</span>`,
    `<span class="preview">${escapeHtml(d.preview)}</span>`
  ]);

  const warnings = a.warnings.length
    ? `<ul class="warnlist">${a.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
    : '<p class="empty">nothing suspicious</p>';

  const growthRows = [
    ['largest single block', num(a.growth.max)],
    ['p90 block', num(a.growth.p90)],
    ['median block', num(a.growth.median)],
    ['blocks', num(t.blocks)],
    ['bytes on disk', num(t.bytes)],
    ['tokens per byte', t.bytes ? (t.tokens / t.bytes).toFixed(3) : '0']
  ];

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ctxledger · ${escapeHtml(meta.source)}</title>
<style>
  :root {
    --bg: #0b0b0d; --panel: #121215; --panel2: #17171b; --line: #26262c;
    --ink: #e8e4dc; --dim: #9a9288; --gold: #d8a75b; --gold-soft: #f3d9a8;
    --ok: #7fae7a; --warn: #d8a75b; --bad: #c4635a;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: var(--bg); color: var(--ink); }
  body {
    font-family: "Segoe UI", "Helvetica Neue", system-ui, -apple-system, "Noto Sans", sans-serif;
    font-size: 14px; line-height: 1.55; padding: 40px 28px 72px;
    background-image: radial-gradient(1200px 420px at 12% -8%, rgba(216,167,91,0.10), transparent 70%);
  }
  .wrap { max-width: 1040px; margin: 0 auto; }
  header { border-bottom: 1px solid var(--line); padding-bottom: 18px; margin-bottom: 26px; display: flex; justify-content: space-between; gap: 24px; align-items: flex-end; }
  .kicker { font-size: 11px; letter-spacing: 0.22em; text-transform: uppercase; color: var(--gold); }
  h1 { font-size: 26px; font-weight: 600; margin: 6px 0 2px; letter-spacing: -0.01em; }
  .sub { color: var(--dim); font-size: 12.5px; }
  .meta { text-align: right; font-size: 12px; color: var(--dim); white-space: nowrap; }
  .grid { display: grid; gap: 14px; }
  .kpis { grid-template-columns: repeat(4, 1fr); margin-bottom: 26px; }
  .card { background: linear-gradient(180deg, var(--panel), var(--panel2)); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px; }
  .kpi .label { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--dim); }
  .kpi .value { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 27px; line-height: 1.15; margin-top: 6px; font-variant-numeric: tabular-nums; }
  .kpi .value small { font-size: 12px; color: var(--dim); margin-left: 4px; }
  .badge { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 99px; border: 1px solid var(--line); margin-top: 8px; }
  .badge.ok { color: var(--ok); border-color: rgba(127,174,122,0.45); }
  .badge.warn { color: var(--warn); border-color: rgba(216,167,91,0.45); }
  .badge.bad { color: var(--bad); border-color: rgba(196,99,90,0.45); }
  .badge.muted { color: var(--dim); }
  section { margin: 30px 0; }
  h2 { font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--dim); font-weight: 600; margin: 0 0 12px; }
  .split { grid-template-columns: 1.15fr 1fr; }
  .barrow { display: grid; grid-template-columns: 118px 1fr 132px; align-items: center; gap: 12px; padding: 5px 0; }
  .barlabel { font-size: 12.5px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bartrack { height: 7px; background: #1d1d22; border-radius: 4px; overflow: hidden; }
  .barfill { display: block; height: 100%; border-radius: 4px; }
  .barvalue { font-family: ui-monospace, Consolas, monospace; font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
  .barvalue em { color: var(--dim); font-style: normal; margin-left: 7px; }
  .spark { display: block; width: 100%; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th { text-align: left; font-weight: 500; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--dim); padding: 0 10px 8px 0; border-bottom: 1px solid var(--line); }
  td { padding: 7px 10px 7px 0; border-bottom: 1px solid rgba(38,38,44,0.55); vertical-align: top; }
  td.first { white-space: nowrap; }
  .mono { font-family: ui-monospace, Consolas, monospace; font-variant-numeric: tabular-nums; }
  .dim { color: var(--dim); }
  .idx { color: var(--gold); font-family: ui-monospace, Consolas, monospace; }
  .tag { font-size: 11px; color: var(--dim); border: 1px solid var(--line); border-radius: 4px; padding: 1px 6px; }
  .label { color: var(--ink); }
  .preview { color: var(--dim); max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .warnlist { margin: 0; padding-left: 18px; }
  .warnlist li { color: var(--gold-soft); padding: 3px 0; }
  .empty { color: var(--dim); font-size: 12.5px; margin: 4px 0; }
  .kv { display: grid; grid-template-columns: 1fr auto; gap: 6px 16px; font-size: 12.5px; }
  .kv span:nth-child(even) { font-family: ui-monospace, Consolas, monospace; text-align: right; font-variant-numeric: tabular-nums; }
  footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--dim); font-size: 11.5px; }
  @media (max-width: 820px) {
    .kpis { grid-template-columns: repeat(2, 1fr); }
    .split { grid-template-columns: 1fr; }
    header { flex-direction: column; align-items: flex-start; }
    .meta { text-align: left; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="kicker">ctxledger report</div>
      <h1>Where the context went</h1>
      <div class="sub">${escapeHtml(meta.source)} · format ${escapeHtml(meta.format)} · ${num(t.blocks)} blocks</div>
    </div>
    <div class="meta">
      generated ${escapeHtml(meta.generatedAt)}<br>
      estimator: heuristic (no BPE table)
    </div>
  </header>

  <div class="grid kpis">
    <div class="card kpi"><div class="label">tokens</div><div class="value">${num(t.tokens)}</div></div>
    <div class="card kpi"><div class="label">budget</div><div class="value">${a.budget ? num(a.budget.limit) : '—'}</div>${budgetBadge(a.budget)}</div>
    <div class="card kpi"><div class="label">repeat waste</div><div class="value">${num(a.wastedByDuplicates)}<small>${pct(a.wastedByDuplicates / Math.max(1, t.tokens))}</small></div></div>
    <div class="card kpi"><div class="label">largest block</div><div class="value">${num(a.growth.max)}<small>${pct(a.growth.max / Math.max(1, t.tokens))}</small></div></div>
  </div>

  <section>
    <h2>cumulative growth</h2>
    <div class="card">${sparkline(a.growth.sparkline)}</div>
  </section>

  <section class="grid split">
    <div class="card">
      <h2>by role</h2>
      ${roleBars}
    </div>
    <div class="card">
      <h2>by kind</h2>
      ${kindBars}
    </div>
  </section>

  <section class="grid split">
    <div class="card">
      <h2>tool traffic</h2>
      ${toolBars}
    </div>
    <div class="card">
      <h2>shape</h2>
      <div class="kv">
        ${growthRows.map(([k, v]) => `<span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span>`).join('')}
      </div>
    </div>
  </section>

  <section>
    <h2>heaviest blocks</h2>
    ${table(
      ['#', 'role', 'label', 'tokens', 'share', 'preview'],
      heaviest,
      'no blocks'
    )}
  </section>

  <section>
    <h2>verbatim repeats</h2>
    ${table(['hash', 'count', 'wasted', 'share', 'preview'], dupes, 'no repeated blocks above the size threshold')}
  </section>

  <section>
    <h2>flags</h2>
    <div class="card">${warnings}</div>
  </section>

  <footer>
    ctxledger 0.1.0 · token counts are heuristic estimates, not tokenizer output.
    Treat differences under ~12% as noise; use a real BPE tokenizer when billing depends on it.
  </footer>
</div>
</body>
</html>`;
}