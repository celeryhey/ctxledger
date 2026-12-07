# ctxledger

[![ci](https://github.com/celeryhey/ctxledger/actions/workflows/ci.yml/badge.svg)](https://github.com/celeryhey/ctxledger/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-d8a75b.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-4a5a68.svg)](package.json)

**See exactly where your context window went.**

- **Live sample report:** <https://celeryhey.github.io/ctxledger/> (generated from `samples/session.jsonl`)

Long agent sessions degrade quietly. By the time the model starts forgetting the beginning of the conversation, you have usually spent half the window on three giant tool outputs and one schema dump you already read twice. `ctxledger` reads a session transcript and tells you what actually costs tokens: per block, per role, per tool, plus the verbatim repeats you paid for more than once.

```console
$ npx ctxledger report session.jsonl --budget 200k

ctxledger 0.1.0  session.jsonl  (jsonl)
────────────────────────────────────────────────────────────
  tokens        1,456
  blocks            18
  on disk        4,149 B
  budget       200,000  ok 0.7%
  repeat waste     278 19.1%

  by role
    tool               968   66.5%
    assistant          355   24.4%
    system              89    6.1%
    user                44    3.0%

  heaviest blocks
    #13   tool:read_file      292   20.1%  { "endpoint": "/v1/frames", "query": {
    #8    tool:run_tests      278   19.1%  error[E0308]: mismatched types --> src/n
    #16   tool:run_tests      278   19.1%  error[E0308]: mismatched types --> src/n

  verbatim repeats
    6ca1242194e8  2×  wastes 278  error[E0308]: mismatched types --> src/net/t
────────────────────────────────────────────────────────────
  heuristic token estimate, not a real tokenizer.
```

Zero dependencies. One file in, one HTML report out, no service, no telemetry, no account.

## Why

Every context-management decision (compact, fork, trim tool output, split the task) is a bet about *where* the budget goes. Without a ledger you are guessing. `ctxledger` is the measurement step: point it at the transcript, read the largest blocks, cut the ones that repeat.

The report answers four questions:

1. **How big is the window now**, and how far is it from the budget?
2. **Which blocks dominate** — a single 40k tool result usually explains most of it.
3. **Who is spending** — `tool` results, assistant prose, system prompt, thinking.
4. **What is pure waste** — identical blocks that appear more than once.

## Install

```bash
node --version   # 20 or newer
npx ctxledger report ./session.jsonl
# or
npm i -g ctxledger
```

Nothing else is installed. The package ships no runtime dependencies.

## Usage

```bash
ctxledger report <file> [--budget 200k] [--top 8] [--html out.html] [--json]
ctxledger check  <file> --budget 200k      # exit 1 when over budget
```

`<file>` may be `-` to read a transcript from stdin.

| flag | meaning |
| --- | --- |
| `-b, --budget` | context budget: `200000`, `200k`, `1m` |
| `--top` | how many heaviest blocks to list (default 8) |
| `--html` | write a self-contained HTML report |
| `--json` | emit the full analysis as JSON |
| `-q, --quiet` | no terminal summary (useful with `--html`/`--json`) |

Exit codes: `0` fine, `1` `check` found the transcript over budget, `2` bad input or usage. That makes it usable directly in CI:

```yaml
- run: npx ctxledger check transcript.jsonl --budget 200k
```

## Transcript shapes it understands

Auto-detected, no configuration:

- **JSON, message arrays** under `messages`, `conversation`, `items`, `transcript`, `turns`, `log`, `history`, `records` — or a bare top-level array.
- **JSONL** — one message object per line (the usual log dump). Each bad line is reported with its number instead of failing silently.
- **Content parts** — Anthropic style `{type:"text"}`, `{type:"tool_use"}`, `{type:"tool_result"}`, `{type:"thinking"}`, `{type:"image"}`, and OpenAI style string content or `[{type:"input_text"}]`.
- **Wrapped records** — `{type:"message", message:{…}}`, `{role, payload:{…}}`.
- **Role aliases** — `human`, `ai`, `developer`, `function` fold into `user`, `assistant`, `system`, `tool`.

Anything else degrades to a single text block holding the record's leftover fields, so an unrecognised schema still gets accounted instead of silently costing zero.

## The token estimate is a heuristic, and it says so

There is no bundled BPE table and no tokenizer dependency. Counting uses character classes with per-class density rates (Han ≈ 1.0 token/char, kana ≈ 1.1, Latin ≈ 4 chars/token, digits ≈ 2.6, spaces ≈ 4.5), which tracks real tokenizers within roughly ±12% on mixed prose and code. `tokens per byte` is printed in the HTML report so you can sanity-check a transcript against your provider's billed numbers.

What this is good for: **relative** answers. Which block is the fattest, which role dominates, how much is duplicated. What it is not good for: exact billing, or comparing two models' prices to the cent. If you need exact counts, run the transcript through the provider's own tokenizer and feed the numbers in.

## HTML report

`--html` writes a single self-contained file: inline CSS, inline SVG chart, no external fonts, scripts or images. Safe to attach to a ticket, commit to a repo, or open on a machine with no network.

```bash
npm run demo    # regenerates docs/index.html from samples/session.jsonl
```

## Library use

```js
import { parseText, normalize, analyze, renderHtml } from 'ctxledger';

const { entries } = parseText(rawTranscript, 'session.jsonl');
const blocks = normalize(entries);
const analysis = analyze(blocks, { budget: '200k', top: 10 });

console.log(analysis.totals.tokens, analysis.wastedByDuplicates);
```

`renderHtml({ analysis, meta })` returns the same self-contained document the CLI writes.

## What the numbers mean

- **tokens** — estimated cost of each block's text. Images are charged a flat 800 as a coarse stand-in for vision pricing.
- **repeat waste** — for a group of *n* identical blocks, the cost of the *n − 1* copies you did not need. Blocks under 40 characters or 24 tokens are skipped, because repeated boilerplate ("File created successfully") is noise, not a finding.
- **budget** — `ok` under 85%, `tight` above it, `over` past 100%.
- **flags** — plain-language findings: over budget, more than 5% of the window duplicated, any single block at or above 5% of the window.

## Tests

```bash
npm test    # node --test, no dependencies
```

28 tests cover token estimation across scripts, every transcript shape above, the duplicate accounting arithmetic, escaping in the HTML report, and CLI exit codes.

## License

MIT