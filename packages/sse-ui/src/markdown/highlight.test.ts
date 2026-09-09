/** markdown 高亮插件测试：走「markdown 源 → HTML」黑盒断言。运行：npm run test -w @sse/ui */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderMarkdownToHtml } from './render-markdown.js';

test('正文关键词被 mark 包裹，出现几次包几次', () => {
  const html = renderMarkdownToHtml('网关超时了，网关重试即可。', { highlightTerms: ['网关'] });
  assert.equal((html.match(/<mark class="sl-md-hl">网关<\/mark>/g) ?? []).length, 2);
});

test('无 highlightTerms 时输出与普通渲染完全一致（零影响）', () => {
  const src = '# 标题\n\n正文 **加粗** 与 `code`。\n';
  assert.equal(renderMarkdownToHtml(src), renderMarkdownToHtml(src, { highlightTerms: [] }));
});

test('高亮不破坏行内语法：加粗内部的词正常渲染 strong', () => {
  const html = renderMarkdownToHtml('使用 **网关重试** 策略', { highlightTerms: ['网关'] });
  assert.ok(html.includes('<strong>'));
  assert.ok(html.includes('<mark class="sl-md-hl">网关</mark>'));
});

test('标题内也能高亮', () => {
  const html = renderMarkdownToHtml('# 网关设计', { highlightTerms: ['网关'] });
  assert.ok(html.includes('<mark class="sl-md-hl">网关</mark>'));
});

test('XSS 防线：关键词含 HTML 时被转义为文本', () => {
  const html = renderMarkdownToHtml('hello <img src=x onerror=alert(1)> world', {
    highlightTerms: ['<img'],
  });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img'));
});

test('多词高亮：交替命中全部包裹', () => {
  const html = renderMarkdownToHtml('网关与数据库的网关', { highlightTerms: ['网关', '数据库'] });
  assert.ok(html.includes('<mark class="sl-md-hl">网关</mark>'));
  assert.ok(html.includes('<mark class="sl-md-hl">数据库</mark>'));
  assert.equal((html.match(/<mark class="sl-md-hl">网关<\/mark>/g) ?? []).length, 2);
});

test('代码围栏内不高亮（v1 豁免）', () => {
  // 不能用「整篇恰好是一个裸 ``` 围栏」当输入——normalizeMarkdownContent
  // 会把整篇围栏剥壳（修复 LLM 脏数据的既有行为），需用嵌在正文中的围栏
  const src = ['网关是正文里的词。', '', '```', '网关 in fence', '```'].join('\n');
  const html = renderMarkdownToHtml(src, { highlightTerms: ['网关'] });
  assert.equal((html.match(/<mark class="sl-md-hl">网关<\/mark>/g) ?? []).length, 1);
  assert.ok(html.includes('sl-md-codeblock'));
  assert.ok(html.includes('网关 in fence'));
});

test('大小写不敏感命中，原文大小写保留', () => {
  const html = renderMarkdownToHtml('Use Nginx proxy', { highlightTerms: ['nginx'] });
  assert.ok(html.includes('<mark class="sl-md-hl">Nginx</mark>'));
});

test('空内容 / 无命中：健壮且无 mark', () => {
  assert.equal(renderMarkdownToHtml('', { highlightTerms: ['x'] }), '');
  assert.ok(!renderMarkdownToHtml('普通文本', { highlightTerms: ['不存在的词'] }).includes('<mark'));
});
