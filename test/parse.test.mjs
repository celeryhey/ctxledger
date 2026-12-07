import test from 'node:test';
import assert from 'node:assert/strict';
import { parseText, normalize, IMAGE_TOKEN_COST } from '../src/parse.mjs';

test('openai style array of messages', () => {
  const { entries, format } = parseText(JSON.stringify({ messages: [
    { role: 'system', content: 'be brief' },
    { role: 'user', content: 'hello there' },
    { role: 'assistant', content: 'hi' }
  ] }));
  assert.equal(format, 'json:messages');
  const blocks = normalize(entries);
  assert.deepEqual(blocks.map((b) => b.role), ['system', 'user', 'assistant']);
  assert.ok(blocks.every((b) => b.tokens > 0));
});

test('anthropic content parts split into text, thinking and tool blocks', () => {
  const raw = JSON.stringify({ messages: [{
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'internal note' },
      { type: 'text', text: 'here is my plan' },
      { type: 'tool_use', name: 'read_file', input: { path: 'a.rs' } }
    ]
  }] });
  const blocks = normalize(parseText(raw).entries);
  assert.deepEqual(blocks.map((b) => b.kind), ['thinking', 'text', 'tool_call']);
  assert.equal(blocks[2].tool, 'read_file');
  assert.match(blocks[2].text, /a\.rs/);
});

test('tool results are attributed to the tool role', () => {
  const raw = JSON.stringify({ messages: [{
    role: 'user',
    content: [{ type: 'tool_result', name: 'run_tests', content: 'build ok' }]
  }] });
  const [block] = normalize(parseText(raw).entries);
  assert.equal(block.role, 'tool');
  assert.equal(block.kind, 'tool_result');
  assert.equal(block.label, 'tool:run_tests');
});

test('wrapper records like {type:"message", message:{...}} unwrap', () => {
  const raw = JSON.stringify({ messages: [
    { type: 'message', message: { role: 'user', content: 'wrapped turn' } }
  ] });
  const [block] = normalize(parseText(raw).entries);
  assert.equal(block.role, 'user');
  assert.equal(block.text, 'wrapped turn');
});

test('role aliases fold into four canonical roles', () => {
  const raw = JSON.stringify({ messages: [
    { role: 'human', content: 'a' },
    { role: 'AI', content: 'b' },
    { role: 'developer', content: 'c' },
    { role: 'function', content: 'd' }
  ] });
  const roles = normalize(parseText(raw).entries).map((b) => b.role);
  assert.deepEqual(roles, ['user', 'assistant', 'system', 'tool']);
});

test('jsonl with one object per line', () => {
  const raw = ['{"role":"user","content":"one"}', '{"role":"assistant","content":"two"}'].join('\n');
  const parsed = parseText(raw);
  assert.equal(parsed.format, 'jsonl');
  assert.equal(parsed.entries.length, 2);
});

test('images are charged a flat cost and carry no text', () => {
  const raw = JSON.stringify({ messages: [{
    role: 'user',
    content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'x' } }]
  }] });
  const blocks = normalize(parseText(raw).entries);
  const image = blocks.find((b) => b.kind === 'image');
  assert.ok(image);
  assert.equal(image.tokens, IMAGE_TOKEN_COST);
  assert.equal(image.text, '');
});

test('unknown shapes degrade to text instead of throwing', () => {
  const raw = JSON.stringify({ messages: [{ role: 'user', payload: { note: 'opaque blob' } }] });
  const blocks = normalize(parseText(raw).entries);
  assert.equal(blocks.length, 1);
  assert.ok(blocks[0].tokens > 0);
});

test('empty transcript is a hard error', () => {
  assert.throws(() => parseText(''), /empty transcript/);
  assert.throws(() => parseText('   \n  '), /empty transcript/);
});

test('broken json reports the offending line', () => {
  assert.throws(() => parseText('{"role":"user"}\n{not json}'), /cannot parse transcript/);
});

test('block indices are dense and unique', () => {
  const raw = JSON.stringify({ messages: [
    { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
    { role: 'assistant', content: 'c' }
  ] });
  const blocks = normalize(parseText(raw).entries);
  assert.deepEqual(blocks.map((b) => b.index), [0, 1, 2]);
});