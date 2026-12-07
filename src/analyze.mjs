/**
 * Accounting and diagnostics over normalized blocks.
 */

import { createHash } from 'node:crypto';

/** Keys whose values reveal repeated blobs worth flagging. */
const DUPLICATE_MIN_CHARS = 40;
const DUPLICATE_MIN_TOKENS = 24;
const SPARKLINE_POINTS = 96;

/**
 * Parse human sizes: 200000, "200k", "1m", "128K".
 * @param {string|number} value
 * @returns {number}
 */
export function parseBudget(value) {
  if (typeof value === 'number') return value;
  const m = String(value).trim().toLowerCase().match(/^([\d.]+)\s*([km]?)$/);
  if (!m) throw new Error(`invalid budget: ${value}`);
  const n = Number(m[1]);
  const scale = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1;
  return Math.round(n * scale);
}

function preview(text, max = 96) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function share(part, whole) {
  if (!whole) return 0;
  return Number((part / whole).toFixed(4));
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[idx];
}

function downsample(values, target) {
  if (values.length <= target) return values.slice();
  const step = values.length / target;
  const out = [];
  for (let i = 0; i < target; i += 1) {
    out.push(values[Math.min(values.length - 1, Math.floor(i * step))]);
  }
  out[out.length - 1] = values[values.length - 1];
  return out;
}

function groupBy(blocks, keyFn) {
  const map = new Map();
  for (const block of blocks) {
    const key = keyFn(block);
    const bucket = map.get(key) || { key, tokens: 0, blocks: 0, bytes: 0 };
    bucket.tokens += block.tokens;
    bucket.blocks += 1;
    bucket.bytes += block.bytes;
    map.set(key, bucket);
  }
  return [...map.values()].sort((a, b) => b.tokens - a.tokens);
}

function findDuplicates(blocks, total) {
  const groups = new Map();

  for (const block of blocks) {
    if (block.kind === 'image') continue;
    const norm = String(block.text || '').replace(/\s+/g, ' ').trim();
    if (norm.length < DUPLICATE_MIN_CHARS || block.tokens < DUPLICATE_MIN_TOKENS) continue;
    const hash = createHash('sha1').update(norm).digest('hex');
    const group = groups.get(hash) || { hash, count: 0, tokens: 0, indices: [], norm };
    group.count += 1;
    group.tokens += block.tokens;
    group.indices.push(block.index);
    groups.set(hash, group);
  }

  return [...groups.values()]
    .filter((group) => group.count > 1)
    .map((group) => ({
      hash: group.hash.slice(0, 12),
      count: group.count,
      tokens: group.tokens,
      wasted: group.tokens - Math.round(group.tokens / group.count),
      share: share(group.tokens - Math.round(group.tokens / group.count), total),
      indices: group.indices,
      preview: preview(group.norm)
    }))
    .sort((a, b) => b.wasted - a.wasted);
}

/**
 * Full analysis of a block list.
 * @param {Array<object>} blocks
 * @param {{budget?: number|string, top?: number, failOver?: boolean}} [options]
 */
export function analyze(blocks, options = {}) {
  const top = options.top ?? 8;
  const budget = options.budget ? parseBudget(options.budget) : null;

  const totalTokens = blocks.reduce((sum, b) => sum + b.tokens, 0);
  const totalBytes = blocks.reduce((sum, b) => sum + b.bytes, 0);
  const totalChars = blocks.reduce((sum, b) => sum + (b.chars || 0), 0);

  const byRole = groupBy(blocks, (b) => b.role).map((row) => ({
    label: row.key,
    tokens: row.tokens,
    blocks: row.blocks,
    share: share(row.tokens, totalTokens)
  }));

  const byKind = groupBy(blocks, (b) => b.kind).map((row) => ({
    label: row.key,
    tokens: row.tokens,
    blocks: row.blocks,
    share: share(row.tokens, totalTokens)
  }));

  const byTool = groupBy(blocks.filter((b) => b.kind === 'tool_call' || b.kind === 'tool_result'), (b) => b.tool || 'unknown')
    .map((row) => ({ label: row.key, tokens: row.tokens, blocks: row.blocks, share: share(row.tokens, totalTokens) }));

  const heaviest = [...blocks]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, top)
    .map((b) => ({
      index: b.index,
      role: b.role,
      kind: b.kind,
      label: b.label,
      tokens: b.tokens,
      share: share(b.tokens, totalTokens),
      preview: preview(b.text)
    }));

  // Cumulative growth: how the window filled up, turn by turn.
  const cumulative = [];
  let running = 0;
  for (const block of blocks) {
    running += block.tokens;
    cumulative.push(running);
  }

  const peaks = blocks.map((b) => b.tokens);
  const rugPulls = blocks
    .filter((b) => b.tokens >= totalTokens * 0.05 && totalTokens > 0)
    .map((b) => ({ index: b.index, label: b.label, tokens: b.tokens, share: share(b.tokens, totalTokens) }))
    .sort((a, b) => b.tokens - a.tokens);

  const duplicates = findDuplicates(blocks, totalTokens);
  const wastedByDuplicates = duplicates.reduce((sum, d) => sum + d.wasted, 0);

  const budgetBlock = budget
    ? {
        limit: budget,
        used: totalTokens,
        remaining: budget - totalTokens,
        pct: Number((totalTokens / budget).toFixed(4)),
        headroomOk: totalTokens <= budget * 0.7,
        status: totalTokens > budget ? 'over' : totalTokens > budget * 0.85 ? 'tight' : 'ok'
      }
    : null;

  const warnings = [];
  if (budgetBlock?.status === 'over') warnings.push(`context exceeds budget by ${totalTokens - budget} tokens`);
  else if (budgetBlock?.status === 'tight') warnings.push(`context is at ${(budgetBlock.pct * 100).toFixed(1)}% of budget`);
  if (wastedByDuplicates > totalTokens * 0.05) {
    warnings.push(`${wastedByDuplicates} tokens (${(share(wastedByDuplicates, totalTokens) * 100).toFixed(1)}%) are verbatim repeats`);
  }
  for (const pull of rugPulls.slice(0, 2)) {
    warnings.push(`block #${pull.index} (${pull.label}) alone is ${(pull.share * 100).toFixed(1)}% of the window`);
  }

  return {
    totals: {
      tokens: totalTokens,
      bytes: totalBytes,
      chars: totalChars,
      blocks: blocks.length,
      cjkHeavy: totalChars > 0 && totalTokens / Math.max(1, totalChars) > 0.45
    },
    byRole,
    byKind,
    byTool,
    heaviest,
    growth: {
      cumulative,
      sparkline: downsample(cumulative, SPARKLINE_POINTS),
      max: percentile(peaks, 100),
      median: percentile(peaks, 50),
      p90: percentile(peaks, 90)
    },
    duplicates,
    wastedByDuplicates,
    rugPulls,
    budget: budgetBlock,
    warnings
  };
}