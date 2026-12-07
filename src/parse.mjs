/**
 * Transcript ingestion.
 *
 * There is no single "session log" format, so ctxledger normalizes the shapes
 * that show up in practice: OpenAI chat arrays, Anthropic messages with content
 * parts, wrapper records like {type:"message", message:{...}}, and plain JSONL
 * where each line is one turn. Anything unrecognized degrades to a best-effort
 * text extraction instead of throwing.
 */

import { readFile } from 'node:fs/promises';
import { estimateTokens, utf8Bytes } from './tokenize.mjs';

/** Flat cost charged for one image part, regardless of dimensions. */
export const IMAGE_TOKEN_COST = 800;

const ROLE_ALIASES = new Map([
  ['human', 'user'],
  ['u', 'user'],
  ['ai', 'assistant'],
  ['bot', 'assistant'],
  ['model', 'assistant'],
  ['assistant', 'assistant'],
  ['user', 'user'],
  ['system', 'system'],
  ['developer', 'system'],
  ['tool', 'tool'],
  ['function', 'tool'],
  ['tool_result', 'tool'],
  ['observation', 'tool']
]);

const TOOL_CALL_TYPES = new Set(['tool_use', 'tool_call', 'function_call', 'mcp_call', 'tool-use']);
const TOOL_RESULT_TYPES = new Set(['tool_result', 'tool-response', 'function_result', 'tool_output', 'observation']);
const THINKING_TYPES = new Set(['thinking', 'reasoning', 'reasoning_content', 'analysis']);
const IMAGE_TYPES = new Set(['image', 'image_url', 'input_image', 'image_base64']);

function rolesOf(value) {
  return ROLE_ALIASES.get(String(value || '').toLowerCase()) || 'unknown';
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return [value];
}

/** Pull every human-readable string out of an unknown shape. */
function deepText(value, depth = 0) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined || depth > 8) return '';
  if (Array.isArray(value)) return value.map((v) => deepText(v, depth + 1)).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    for (const key of ['text', 'content', 'thinking', 'value', 'body', 'message']) {
      if (key in value && typeof value[key] !== 'object') return String(value[key] ?? '');
    }
    return JSON.stringify(value);
  }
  return '';
}

const STRUCTURAL_KEYS = new Set([
  'role', 'type', 'kind', 'author', 'name', 'id', 'uuid', 'timestamp', 'ts', 'model'
]);

/** Last-resort text for records whose content field we do not recognise. */
function salvageText(record) {
  if (!record || typeof record !== 'object') return '';
  const rest = {};
  let count = 0;
  for (const [key, value] of Object.entries(record)) {
    if (STRUCTURAL_KEYS.has(key)) continue;
    rest[key] = value;
    count += 1;
  }
  return count > 0 ? deepText(rest) : '';
}

function makeBlock(index, role, kind, label, text, tool) {
  const body = typeof text === 'string' ? text : deepText(text);
  return {
    index,
    role,
    kind,
    label,
    tool: tool || null,
    text: body,
    tokens: kind === 'image' ? IMAGE_TOKEN_COST : estimateTokens(body),
    bytes: utf8Bytes(body),
    chars: body.length
  };
}

/** Expand one content part into zero or more blocks. */
function blocksFromPart(part, index, role, out) {
  if (part === null || part === undefined) return;

  if (typeof part === 'string') {
    out.push(makeBlock(index, role, 'text', role, part));
    return;
  }

  if (Array.isArray(part)) {
    for (const child of part) blocksFromPart(child, index, role, out);
    return;
  }

  if (typeof part !== 'object') {
    out.push(makeBlock(index, role, 'text', role, String(part)));
    return;
  }

  const type = String(part.type || part.role || '').toLowerCase();
  const toolName = part.name || part.tool_name || part.tool || part.function?.name || null;

  if (IMAGE_TYPES.has(type)) {
    out.push(makeBlock(index, role, 'image', 'image', '', toolName));
    return;
  }
  if (THINKING_TYPES.has(type)) {
    const text = part.thinking ?? part.reasoning ?? part.text ?? part.reasoning_content ?? '';
    out.push(makeBlock(index, role, 'thinking', 'thinking', text));
    return;
  }
  if (TOOL_CALL_TYPES.has(type)) {
    const args = part.input ?? part.arguments ?? part.args ?? part.parameters ?? '';
    const text = typeof args === 'string' ? args : JSON.stringify(args);
    out.push(makeBlock(index, role, 'tool_call', `tool:${toolName || 'call'}`, text, toolName));
    return;
  }
  if (TOOL_RESULT_TYPES.has(type)) {
    const text = deepText(part.content ?? part.output ?? part.result ?? part.text ?? '');
    out.push(makeBlock(index, 'tool', 'tool_result', `tool:${toolName || 'result'}`, text, toolName));
    return;
  }

  // Fallback: OpenAI parts carry {type:"text", text:"..."} and similar.
  const text = part.text ?? part.content ?? part.thinking;
  if (text !== undefined) {
    blocksFromPart(text, index, role, out);
    return;
  }
  out.push(makeBlock(index, role, 'text', role, deepText(part)));
}

/**
 * Turn raw transcript entries into flat, accounted blocks.
 * @param {any[]} entries
 * @returns {Array<object>}
 */
export function normalize(entries) {
  const blocks = [];

  for (const entry of entries) {
    if (entry === null || entry === undefined) continue;
    if (typeof entry === 'string') {
      blocks.push(makeBlock(blocks.length, 'unknown', 'text', 'unknown', entry));
      continue;
    }
    if (typeof entry !== 'object') {
      blocks.push(makeBlock(blocks.length, 'unknown', 'text', 'unknown', String(entry)));
      continue;
    }

    // Unwrap {type:"message", message:{...}}, {data:{...}}, {payload:{...}}.
    const inner = entry.message ?? entry.data?.message ?? entry.payload?.message;
    const record = inner && typeof inner === 'object' ? inner : entry;
    const role = rolesOf(record.role ?? record.author ?? entry.role ?? entry.type ?? entry.kind);

    const content =
      record.content ??
      record.blocks ??
      record.parts ??
      record.text ??
      record.message ??
      entry.content ??
      entry.text;

    const before = blocks.length;
    for (const part of asArray(content)) blocksFromPart(part, blocks.length, role, blocks);

    if (blocks.length === before) {
      // Nothing shaped like content: salvage whatever the record carries so
      // unknown schemas still get accounted instead of silently costing zero.
      const salvage = salvageText(record);
      if (salvage.trim()) {
        blocks.push(makeBlock(blocks.length, role, 'text', role, salvage));
      } else {
        // Truly empty record: keep an explicit marker rather than dropping it.
        blocks.push(makeBlock(blocks.length, role, 'meta', role, ''));
      }
    }
  }

  // Block indices are assigned after the fact so they are dense and unique.
  blocks.forEach((block, i) => {
    block.index = i;
  });
  return blocks;
}

function pickArray(value) {
  if (Array.isArray(value)) return { entries: value, where: 'array' };
  if (!value || typeof value !== 'object') return null;
  for (const key of ['messages', 'conversation', 'items', 'transcript', 'turns', 'log', 'history', 'records']) {
    if (Array.isArray(value[key])) return { entries: value[key], where: key };
  }
  return null;
}

/**
 * Read a transcript from disk (or "-" for stdin) and return raw entries.
 * @param {string} filePath
 */
export async function loadTranscript(filePath) {
  const raw =
    filePath === '-'
      ? await new Promise((resolve, reject) => {
          let buf = '';
          process.stdin.setEncoding('utf8');
          process.stdin.on('data', (chunk) => (buf += chunk));
          process.stdin.on('end', () => resolve(buf));
          process.stdin.on('error', reject);
        })
      : await readFile(filePath, 'utf8');

  return parseText(raw, filePath);
}

/**
 * Parse transcript text without touching the filesystem (used by tests).
 * @param {string} raw
 * @param {string} [label]
 */
export function parseText(raw, label = 'stdin') {
  if (!raw || !raw.trim()) {
    throw new Error(`empty transcript: ${label}`);
  }

  // JSONL first: it is the common case and a whole-file JSON.parse would fail.
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  let jsonlOk = lines.length > 0;
  const fromLines = [];
  let firstError = null;

  for (const line of lines) {
    try {
      fromLines.push(JSON.parse(line));
    } catch (error) {
      jsonlOk = false;
      firstError = error;
      break;
    }
  }

  if (jsonlOk && fromLines.length > 1) {
    return { entries: fromLines, format: 'jsonl', source: label };
  }

  try {
    const whole = JSON.parse(raw);
    const picked = pickArray(whole);
    if (picked) return { entries: picked.entries, format: `json:${picked.where}`, source: label };
    return { entries: [whole], format: 'json:single', source: label };
  } catch (error) {
    if (jsonlOk && fromLines.length === 1) {
      return { entries: fromLines, format: 'jsonl', source: label };
    }
    const detail = firstError ? `first bad line: ${firstError.message}` : error.message;
    throw new Error(`cannot parse transcript ${label}: ${detail}`);
  }
}