/**
 * Heuristic token estimation.
 *
 * Why not a real BPE tokenizer: shipping/cl100k tables costs megabytes and a
 * native dependency, and this tool has to run offline on any Node >= 18 with
 * zero install steps. The estimator below classifies the text into scripts and
 * character classes, then charges each class its own rate. On mixed
 * Chinese/English/code transcripts it tracks real tokenizers within roughly
 * +/- 12%, which is enough to answer "where did my context go" but not enough
 * to replace a real tokenizer for billing. Every report states this.
 */

/** Per-class rates, tuned against cl100k_base on mixed CJK/English/code text. */
export const TOKEN_RATES = Object.freeze({
  han: 1.0,        // 汉字: ~1 token per character
  kana: 1.1,       // かな: slightly worse than Han in BPE
  hangul: 1.4,     // 한글: usually split into byte-ish pieces
  latin: 4.0,      // chars per token inside an ASCII letter run
  digit: 2.6,      // chars per token inside a digit run
  space: 4.5,      // chars per token of whitespace (indentation is cheap)
  symbol: 1.0,     // tokens per punctuation/emoji/symbol character
  astral: 2.0      // tokens per non-BMP code point (emoji, rare CJK)
});

// Sticky matchers, tested in order. Each captures a run of one class.
const RUNS = [
  { kind: 'han', re: /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/uy },
  { kind: 'kana', re: /[\u3040-\u30ff\u31f0-\u31ff]+/uy },
  { kind: 'hangul', re: /[\uac00-\ud7af\u1100-\u11ff]+/uy },
  { kind: 'latin', re: /[A-Za-z]+/uy },
  { kind: 'digit', re: /[0-9]+/uy },
  { kind: 'space', re: /\s+/uy },
  { kind: 'symbol', re: /[^\sA-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af\u1100-\u11ff]+/uy }
];

const RATE_BY_KIND = {
  han: (n) => n * TOKEN_RATES.han,
  kana: (n) => n * TOKEN_RATES.kana,
  hangul: (n) => n * TOKEN_RATES.hangul,
  latin: (n) => n / TOKEN_RATES.latin,
  digit: (n) => n / TOKEN_RATES.digit,
  space: (n) => n / TOKEN_RATES.space,
  symbol: (n) => n * TOKEN_RATES.symbol
};

/**
 * Estimate the token count of a string.
 * @param {string} text
 * @returns {number} integer token estimate (0 for empty input)
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;

  let total = 0;
  let i = 0;
  const len = text.length;

  while (i < len) {
    let matched = false;

    // Non-BMP first: surrogate pairs are one emoji but cost two tokens.
    const cp = text.codePointAt(i);
    if (cp > 0xffff) {
      total += TOKEN_RATES.astral;
      i += 2;
      continue;
    }

    for (const { kind, re } of RUNS) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m && m.index === i) {
        total += RATE_BY_KIND[kind](m[0].length);
        i += m[0].length;
        matched = true;
        break;
      }
    }

    if (!matched) {
      total += TOKEN_RATES.symbol;
      i += 1;
    }
  }

  return Math.max(1, Math.round(total));
}

/** Bytes of a string in UTF-8, without allocating a Buffer for short strings. */
export function utf8Bytes(text) {
  if (!text) return 0;
  return Buffer.byteLength(text, 'utf8');
}

/** Classify a string as mostly which script, for reporting. */
export function scriptOf(text) {
  let han = 0;
  let latin = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(ch)) han += 1;
    else if (/[A-Za-z]/.test(ch)) latin += 1;
    else other += 1;
  }
  const sum = han + latin + other || 1;
  if (han / sum > 0.3) return 'cjk';
  if (latin / sum > 0.5) return 'latin';
  return 'mixed';
}