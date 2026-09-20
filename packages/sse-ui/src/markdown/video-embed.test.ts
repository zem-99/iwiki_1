import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';

const win = new Window();
globalThis.window = win as unknown as Window & typeof globalThis;
globalThis.document = win.document as unknown as Document;
globalThis.Node = win.Node as unknown as typeof Node;
globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;

const { parseVideoReference } = await import('./video-embed.js');
const { renderMarkdownToHtml } = await import('./render-markdown.js');
const {
  markdownToEditableHtml,
  editableHtmlToMarkdown,
} = await import('./md-html.js');

test('parses marketplace video IDs and URLs', () => {
  assert.equal(parseVideoReference('8'), 8);
  assert.equal(parseVideoReference('/video/8'), 8);
  assert.equal(parseVideoReference('https://ssemarket.cn/video/8'), 8);
  assert.equal(parseVideoReference('https://example.com/video/8'), null);
});

test('renders an exact video block as a constrained iframe', () => {
  const html = renderMarkdownToHtml('Before\n\n{{video:8}}\n\nAfter');

  assert.match(html, /<iframe[^>]+src="https:\/\/ssemarket\.cn\/embed\/video\/8"/);
  assert.match(html, /loading="lazy"/);
  assert.match(html, /sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"/);
  assert.doesNotMatch(html, /\{\{video:8\}\}/);
});

test('does not turn malformed video syntax into an iframe', () => {
  const html = renderMarkdownToHtml('{{video:8x}}');

  assert.match(html, /\{\{video:8x\}\}/);
  assert.doesNotMatch(html, /<iframe/);
});

test('preserves video blocks through the WYSIWYG markdown round trip', () => {
  const html = markdownToEditableHtml('Before\n\n{{video:8}}\n');
  const root = document.createElement('div');

  root.innerHTML = html;
  assert.match(html, /class="sl-md-video-card"[^>]+data-video-id="8"/);
  assert.match(html, /contenteditable="false"/);
  assert.equal(editableHtmlToMarkdown(root), 'Before\n\n{{video:8}}\n');
});
