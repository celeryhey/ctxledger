#!/usr/bin/env node
/**
 * ctxledger CLI.
 *
 *   ctxledger report <transcript> [--html out.html] [--json] [--budget 200k] [--top 8]
 *   ctxledger check  <transcript> --budget 128k
 *
 * Exit codes: 0 fine, 1 budget exceeded (check only), 2 bad input or usage.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadTranscript, normalize } from './parse.mjs';
import { analyze, parseBudget } from './analyze.mjs';
import { renderHtml } from './report-html.mjs';

const VERSION = '0.1.0';

const COLOR = process.env.NO_COLOR === undefined && process.stdout.isTTY;
const c = {
  gold: (s) => (COLOR ? `\x1b[38;5;179m${s}\x1b[0m` : s),
  dim: (s) => (COLOR ? `\x1b[2m${s}\x1b[0m` : s),
  bold: (s) => (COLOR ? `\x1b[1m${s}\x1b[0m` : s),
  bad: (s) => (COLOR ? `\x1b[31m${s}\x1b[0m` : s),
  ok: (s) => (COLOR ? `\x1b[32m${s}\x1b[0m` : s)
};

const USAGE = `ctxledger ${VERSION} — where did the context window go?

usage:
  ctxledger report <transcript> [options]
  ctxledger check  <transcript> --budget <n>

options:
  --budget <n>    context limit, accepts 200000, 200k or 1m
  --html <path>   write a self-contained HTML report
  --json          print machine-readable JSON to stdout
  --top <n>       how many heavy blocks to show (default 8)
  --quiet         suppress the human summary
  -h, --help      this text
  -v, --version   print version

transcript: a .jsonl / .json session log, or - for stdin.
`;

function fmt(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function pct(x) {
  return `${((x || 0) * 100).toFixed(1)}%`;
}

function pad(text, width, right = false) {
  const s = String(text);
  const visible = s.length;
  if (visible >= width) return s.slice(0, width);
  return right ? ' '.repeat(width - visible) + s : s + ' '.repeat(width - visible);
}

function humanSummary({ analysis, meta, htmlPath }) {
  const a = analysis;
  const lines = [];
  const rule = c.dim('─'.repeat(64));

  lines.push('');
  lines.push(`${c.bold('ctxledger')} ${c.dim(VERSION)}  ${meta.source}  ${c.dim(`(${meta.format})`)}`);
  lines.push(rule);

  const budgetText = a.budget
    ? `${fmt(a.budget.limit)}  ${a.budget.status === 'over' ? c.bad('OVER') : a.budget.status === 'tight' ? c.gold('tight') : c.ok('ok')} ${c.dim(pct(a.budget.pct))}`
    : c.dim('not set');

  const rows = [
    ['tokens', fmt(a.totals.tokens)],
    ['blocks', fmt(a.totals.blocks)],
    ['on disk', fmt(a.totals.bytes) + ' B'],
    ['budget', budgetText],
    ['repeat waste', `${fmt(a.wastedByDuplicates)} ${c.dim(pct(a.wastedByDuplicates / Math.max(1, a.totals.tokens)))}`]
  ];
  for (const [k, v] of rows) lines.push(`  ${pad(k, 14)}${v}`);

  lines.push('');
  lines.push(`  ${c.dim('by role')}`);
  for (const row of a.byRole) {
    lines.push(`    ${pad(row.label, 12)}${pad(fmt(row.tokens), 10, true)}  ${pad(pct(row.share), 7, true)}`);
  }

  lines.push('');
  lines.push(`  ${c.dim('heaviest blocks')}`);
  for (const b of a.heaviest) {
    lines.push(
      `    ${c.gold(`#${b.index}`.padEnd(5))} ${pad(b.label, 22)}${pad(fmt(b.tokens), 9, true)} ${pad(pct(b.share), 7, true)}  ${c.dim(b.preview.slice(0, 40))}`
    );
  }

  if (a.duplicates.length) {
    lines.push('');
    lines.push(`  ${c.dim('verbatim repeats')}`);
    for (const d of a.duplicates.slice(0, 5)) {
      lines.push(`    ${c.dim(d.hash)}  ${d.count}×  wastes ${fmt(d.wasted)}  ${c.dim(d.preview.slice(0, 44))}`);
    }
  }

  if (a.warnings.length) {
    lines.push('');
    lines.push(`  ${c.gold('flags')}`);
    for (const w of a.warnings) lines.push(`    · ${w}`);
  }

  if (htmlPath) {
    lines.push('');
    lines.push(`  ${c.dim('html')} ${htmlPath}`);
  }

  lines.push(rule);
  lines.push(c.dim('  heuristic token estimate, not a real tokenizer.'));
  lines.push('');
  return lines.join('\n');
}

async function writeHtml(path, payload) {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, renderHtml(payload), 'utf8');
  return target;
}

async function main(argv) {
  const [command, ...rest] = argv;

  if (!command || command === '-h' || command === '--help' || command === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (command === '-v' || command === '--version') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      budget: { type: 'string', short: 'b' },
      html: { type: 'string' },
      json: { type: 'boolean', default: false },
      top: { type: 'string', default: '8' },
      quiet: { type: 'boolean', default: false }
    }
  });

  const source = positionals[0];
  if (!source) {
    process.stderr.write(`ctxledger: missing transcript path\n\n${USAGE}`);
    return 2;
  }

  if (command !== 'report' && command !== 'check') {
    process.stderr.write(`ctxledger: unknown command "${command}"\n\n${USAGE}`);
    return 2;
  }

  if (command === 'check' && !values.budget) {
    process.stderr.write('ctxledger: check needs --budget\n');
    return 2;
  }

  let budget;
  try {
    budget = values.budget ? parseBudget(values.budget) : undefined;
  } catch (error) {
    process.stderr.write(`ctxledger: ${error.message}\n`);
    return 2;
  }

  let blocks;
  let meta;
  try {
    const { entries, format } = await loadTranscript(source);
    blocks = normalize(entries);
    meta = {
      source: source === '-' ? '<stdin>' : source,
      format,
      generatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z'
    };
  } catch (error) {
    process.stderr.write(`ctxledger: ${error.message}\n`);
    return 2;
  }

  if (blocks.length === 0) {
    process.stderr.write('ctxledger: transcript produced no blocks\n');
    return 2;
  }

  const analysis = analyze(blocks, { budget, top: Number(values.top) || 8 });
  let htmlPath = null;

  if (values.html) {
    htmlPath = await writeHtml(values.html, { analysis, meta });
  }

  if (values.json) {
    process.stdout.write(
      `${JSON.stringify({ meta, analysis: { ...analysis, growth: { ...analysis.growth, cumulative: undefined } } }, null, 2)}\n`
    );
  } else if (!values.quiet) {
    process.stdout.write(`${humanSummary({ analysis, meta, htmlPath })}\n`);
  }

  if (command === 'check' && analysis.budget && analysis.budget.status === 'over') {
    if (!values.json && !values.quiet) {
      process.stderr.write(`ctxledger: over budget by ${fmt(analysis.budget.used - analysis.budget.limit)} tokens\n`);
    }
    return 1;
  }

  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`ctxledger: ${error?.stack || error}\n`);
    process.exitCode = 2;
  });