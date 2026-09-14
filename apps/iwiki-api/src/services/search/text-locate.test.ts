/** text-locate 单元测试：行偏移 / (line,col) 换算 / snippet 提取。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLineIndex, locateLineCol, extractSnippet } from './text-locate.js';
import type { AcHit } from './ac-automaton.js';

test('buildLineIndex：每行的码点起点正确', () => {
  // a(0) b(1) \n(2) c(3) \n(4) \n(5) d(6) e(7)
  const idx = buildLineIndex('ab\nc\n\nde');
  assert.deepEqual(idx.lineStartsCp, [0, 3, 5, 6]);
  assert.equal(idx.charCount, 8);
});

test('buildLineIndex：空文本单行', () => {
  const idx = buildLineIndex('');
  assert.deepEqual(idx.lineStartsCp, [0]);
  assert.equal(idx.charCount, 0);
});

test('buildLineIndex：无换行的长文本就是一行', () => {
  assert.deepEqual(buildLineIndex('hello').lineStartsCp, [0]);
});

test('buildLineIndex：两套偏移表平行（emoji 行验证 UTF-16 差异）', () => {
  // 😀 占 1 码点 / 2 UTF-16 单元
  const idx = buildLineIndex('😀\na');
  assert.deepEqual(idx.lineStartsCp, [0, 2]);
  assert.deepEqual(idx.lineStartsU16, [0, 3]);
  assert.equal(idx.charCount, 3);
});

test('locateLineCol：各行首字符定位', () => {
  const idx = buildLineIndex('alpha\nbeta\ngamma');
  assert.deepEqual(locateLineCol(idx, 0), { line: 1, col: 1 });
  assert.deepEqual(locateLineCol(idx, 6), { line: 2, col: 1 });
  assert.deepEqual(locateLineCol(idx, 11), { line: 3, col: 1 });
});

test('locateLineCol：行中间与行尾', () => {
  const idx = buildLineIndex('alpha\nbeta\ngamma');
  assert.deepEqual(locateLineCol(idx, 3), { line: 1, col: 4 });
  assert.deepEqual(locateLineCol(idx, 8), { line: 2, col: 3 });
});

test('locateLineCol：中文按 1 字符计数', () => {
  // 网(0) 关(1) 设(2) 计(3) \n(4) 数(5) 据(6) 库(7)
  const idx = buildLineIndex('网关设计\n数据库');
  assert.deepEqual(locateLineCol(idx, 5), { line: 2, col: 1 });
  assert.deepEqual(locateLineCol(idx, 2), { line: 1, col: 3 });
});

test('locateLineCol：emoji（代理对）按 1 个字符计数', () => {
  const idx = buildLineIndex('😀ab\ncd'); // 😀(0) a(1) b(2) \n(3) c(4) d(5)
  assert.deepEqual(locateLineCol(idx, 4), { line: 2, col: 1 });
  assert.deepEqual(locateLineCol(idx, 1), { line: 1, col: 2 });
});

test('locateLineCol：越界偏移夹紧到文本末尾，不崩溃', () => {
  const r = locateLineCol(buildLineIndex('ab\ncd'), 999);
  assert.equal(r.line, 2);
  assert.ok(r.col >= 1);
});

test('extractSnippet：短行完整返回，不带省略号', () => {
  // 这(6)一(7)行(8)有(9)目(10)标(11)词(12)
  const idx = buildLineIndex('第一行内容\n这一行有目标词\n第三行');
  const hits: AcHit[] = [{ keyword: '目标词', start: 10, end: 13 }];
  const snip = extractSnippet(idx, hits);
  assert.equal(snip, '这一行有目标词');
  assert.ok(!snip.includes('…'));
});

test('extractSnippet：超长行以命中为中心截断，两侧加省略号', () => {
  const idx = buildLineIndex('x'.repeat(500) + '目标' + 'y'.repeat(500));
  const hits: AcHit[] = [{ keyword: '目标', start: 500, end: 502 }];
  const snip = extractSnippet(idx, hits);
  assert.ok(snip.includes('目标'));
  assert.ok(snip.startsWith('…'));
  assert.ok(snip.endsWith('…'));
  assert.ok(snip.length <= 2 * 80 + 2 + 2);
});

test('extractSnippet：命中在行首，只有右侧省略号', () => {
  const idx = buildLineIndex('目标' + 'z'.repeat(300));
  const hits: AcHit[] = [{ keyword: '目标', start: 0, end: 2 }];
  const snip = extractSnippet(idx, hits);
  assert.ok(snip.startsWith('目标'));
  assert.ok(snip.endsWith('…'));
  assert.ok(!snip.startsWith('…'));
});

test('extractSnippet：多个命中取第一个为中心；空命中返回空串', () => {
  const idx = buildLineIndex('A目标B目标C');
  const two: AcHit[] = [
    { keyword: '目标', start: 1, end: 3 },
    { keyword: '目标', start: 4, end: 6 },
  ];
  assert.ok(extractSnippet(idx, two).startsWith('A'));
  assert.equal(extractSnippet(idx, []), '');
});

test('extractSnippet：单行超长文本（无换行）也能安全截断', () => {
  // 关(5000) 键(5001) 词(5002)
  const idx = buildLineIndex('q'.repeat(5000) + '关键词' + 'q'.repeat(5000));
  const hits: AcHit[] = [{ keyword: '关键词', start: 5000, end: 5003 }];
  const snip = extractSnippet(idx, hits);
  assert.ok(snip.includes('关键词'));
  assert.ok(snip.length <= 170);
});

test('extractSnippet：保留原文大小写（索引建在原文上，不是小写副本）', () => {
  const idx = buildLineIndex('The Gateway uses RetryPolicy=ExponentialBackoff for HTTP 504.');
  const hits: AcHit[] = [{ keyword: 'gateway', start: 4, end: 11 }];
  const snip = extractSnippet(idx, hits);
  assert.equal(snip, 'The Gateway uses RetryPolicy=ExponentialBackoff for HTTP 504.');
  assert.ok(!snip.includes('the gateway'));
});

test('extractSnippet：超长英文行截断后依旧保留大小写', () => {
  const idx = buildLineIndex('x'.repeat(500) + 'API Gateway' + 'y'.repeat(500));
  const hits: AcHit[] = [{ keyword: 'api', start: 500, end: 503 }];
  const snip = extractSnippet(idx, hits);
  assert.ok(snip.includes('API Gateway'));
  assert.ok(snip.startsWith('…') && snip.endsWith('…'));
});
