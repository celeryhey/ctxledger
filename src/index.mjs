/**
 * Public library surface. Everything the CLI does is callable from code:
 *
 *   import { parseText, normalize, analyze } from 'ctxledger';
 *   const { entries } = parseText(raw);
 *   const analysis = analyze(normalize(entries), { budget: '200k' });
 */

export { estimateTokens, utf8Bytes, scriptOf, TOKEN_RATES } from './tokenize.mjs';
export { parseText, loadTranscript, normalize, IMAGE_TOKEN_COST } from './parse.mjs';
export { analyze, parseBudget } from './analyze.mjs';
export { renderHtml } from './report-html.mjs';