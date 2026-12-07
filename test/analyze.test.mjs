import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, parseBudget } from '../src/analyze.mjs';
import { normalize, parseText } from '../src/parse.mjs';
import { renderHtml } from '../src/report-html.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'src', 'cli.mjs');

function blocksOf(messages) {
  return normalize(parseText(JSON.stringify({ messages })).entries);
}

test('parseBudget accepts plain, k and m suffixes', () => {
  assert.equal(parseBudget(1000), 1000);
  assert.equal(parseBudget('200000'), 200000);
  assert.equal(parseBudget('128k'), 128000);
  assert.equal(parseBudget('1.5m'), 1500000);
  assert.throws(() => parseBudget('lots'), /invalid budget/);
});

test('budget status moves ok -> tight -> over', () => {
  const blocks = blocksOf([{ role: 'user', content: 'x '.repeat(400) }]);
  const total = analyze(blocks).totals.tokens;
  assert.equal(analyze(blocks, { budget: total * 2 }).budget.status, 'ok');
  assert.equal(analyze(blocks, { budget: Math.round(total / 0.9) }).budget.status, 'tight');
  assert.equal(analyze(blocks, { budget: Math.round(total / 2) }).budget.status, 'over');
});

test('verbatim repeats are counted once as waste', () => {
  const payload =
    'the same long tool output pasted into the transcript three times in a row, ' +
    'with enough words that the duplicate detector clears its minimum block size ' +
    'and reports the repetition rather than treating it as boilerplate noise';
  const blocks = blocksOf([
    { role: 'user', content: payload },
    { role: 'user', content: payload },
    { role: 'user', content: payload }
  ]);
  const a = analyze(blocks);
  assert.equal(a.duplicates.length, 1);
  assert.equal(a.duplicates[0].count, 3);
  const expectedWaste = a.duplicates[0].tokens - Math.round(a.duplicates[0].tokens / 3);
  assert.equal(a.wastedByDuplicates, expectedWaste);
  assert.ok(a.warnings.some((w) => /verbatim repeats/.test(w)));
});

test('short repeats are ignored on purpose', () => {
  const blocks = blocksOf([
    { role: 'user', content: 'ok' },
    { role: 'user', content: 'ok' },
    { role: 'user', content: 'ok' }
  ]);
  assert.equal(analyze(blocks).duplicates.length, 0);
});

test('heaviest blocks are sorted and share adds up over the top n only', () => {
  const blocks = blocksOf([
    { role: 'user', content: 'small' },
    { role: 'user', content: 'y '.repeat(500) },
    { role: 'user', content: 'z '.repeat(50) }
  ]);
  const a = analyze(blocks, { top: 2 });
  assert.equal(a.heaviest.length, 2);
  assert.ok(a.heaviest[0].tokens >= a.heaviest[1].tokens);
  assert.ok(a.heaviest[0].share > 0.5);
});

test('byRole shares sum to roughly one', () => {
  const blocks = blocksOf([
    { role: 'system', content: 'rules' },
    { role: 'user', content: 'ask something' },
    { role: 'assistant', content: 'answer something' }
  ]);
  const sum = analyze(blocks).byRole.reduce((s, r) => s + r.share, 0);
  assert.ok(Math.abs(sum - 1) < 0.01, `sum was ${sum}`);
});

test('html report is self-contained and escapes user text', () => {
  const blocks = blocksOf([{ role: 'user', content: '<script>alert(1)</script>' }]);
  const html = renderHtml({ analysis: analyze(blocks), meta: { source: 'x.jsonl', format: 'jsonl', generatedAt: 'now' } });
  assert.match(html, /^<!doctype html>/);
  assert.ok(!html.includes('<script>alert(1)'), 'raw script from transcript leaked into report');
  assert.ok(html.includes('&lt;script&gt;'), 'expected escaped script text');
  assert.ok(!/https?:\/\//.test(html.replace(/<html[^>]*>/, '')), 'report must not reference external resources');
});

test('cli exits 1 when the budget is exceeded, 0 when it fits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxledger-'));
  try {
    const file = join(dir, 's.jsonl');
    writeFileSync(file, '{"role":"user","content":"' + 'token '.repeat(2000) + '"}\n', 'utf8');

    const tight = spawnSync(process.execPath, [CLI, 'check', file, '--budget', '100'], { encoding: 'utf8' });
    assert.equal(tight.status, 1, tight.stderr);

    const roomy = spawnSync(process.execPath, [CLI, 'check', file, '--budget', '1m'], { encoding: 'utf8' });
    assert.equal(roomy.status, 0, roomy.stderr);

    const json = spawnSync(process.execPath, [CLI, 'report', file, '--json'], { encoding: 'utf8' });
    assert.equal(json.status, 0, json.stderr);
    const parsed = JSON.parse(json.stdout);
    assert.ok(parsed.analysis.totals.tokens > 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli rejects a missing path and an unknown command', () => {
  assert.equal(spawnSync(process.execPath, [CLI, 'report'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [CLI, 'frobnicate', 'x'], { encoding: 'utf8' }).status, 2);
});