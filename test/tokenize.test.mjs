import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, scriptOf, utf8Bytes } from '../src/tokenize.mjs';

test('empty and whitespace-only input costs nothing', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
  assert.ok(estimateTokens('   ') <= 1);
});

test('english prose lands near 4 chars per token', () => {
  const text = 'The quick brown fox jumps over the lazy dog and keeps running for a while.';
  const tokens = estimateTokens(text);
  const ratio = text.length / tokens;
  assert.ok(ratio > 3.2 && ratio < 5.2, `ratio was ${ratio.toFixed(2)}`);
});

test('chinese costs about one token per character', () => {
  const text = '上下文窗口的预算审计工具，用来查看每一条消息到底吃掉了多少 token。';
  const tokens = estimateTokens(text);
  assert.ok(tokens > text.length * 0.75 && tokens < text.length * 1.35, `${tokens} vs ${text.length}`);
});

test('counting is monotonic under concatenation', () => {
  const a = 'function decode(buffer) { return codec.read(buffer); }';
  const b = '错误：类型不匹配，期望 Frame，得到 Result。';
  assert.ok(estimateTokens(a + b) >= Math.max(estimateTokens(a), estimateTokens(b)));
});

test('long numbers and identifiers are not free', () => {
  const digits = '1234567890'.repeat(6);
  assert.ok(estimateTokens(digits) >= 20);
  assert.ok(estimateTokens('1234567890') >= 3);
});

test('emoji costs real tokens', () => {
  assert.ok(estimateTokens('🚀🔥🎯') >= 4);
});

test('utf8Bytes matches Buffer length', () => {
  assert.equal(utf8Bytes('héllo 中文'), Buffer.byteLength('héllo 中文', 'utf8'));
  assert.equal(utf8Bytes(''), 0);
});

test('scriptOf separates latin, cjk and mixed', () => {
  assert.equal(scriptOf('hello world this is english'), 'latin');
  assert.equal(scriptOf('这是一段纯中文内容，用来测试脚本识别'), 'cjk');
  assert.equal(scriptOf('混合 mixed 123'), 'mixed');
});