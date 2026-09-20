const marketplaceVideoUrlPattern = /^https?:\/\//i;

const allowedHosts = new Set([
  'ssemarket.cn',
  'www.ssemarket.cn',
  'localhost',
  '127.0.0.1',
]);

export function parseVideoReference(value: string | number): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const id = Number(text);
    return id > 0 ? id : null;
  }

  const marker = text.lastIndexOf('/video/');
  if (marker === -1) return null;

  if (marketplaceVideoUrlPattern.test(text)) {
    try {
      const url = new URL(text);
      if (!allowedHosts.has(url.hostname.toLowerCase())) return null;
    } catch {
      return null;
    }
  } else if (marker !== 0) {
    return null;
  }

  const rawID = text.slice(marker + '/video/'.length).replace(/\/$/, '');
  if (!/^\d+$/.test(rawID)) return null;

  const id = Number(rawID);
  return id > 0 ? id : null;
}

export function videoEmbedIframeHtml(videoID: number): string {
  return [
    '<iframe',
    '  class="sl-md-video-embed"',
    `  src="https://ssemarket.cn/embed/video/${videoID}"`,
    `  title="SSE Market 视频 ${videoID}"`,
    '  loading="lazy"',
    '  sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"',
    '  allow="fullscreen; picture-in-picture"',
    '  referrerpolicy="strict-origin-when-cross-origin"',
    '></iframe>',
  ].join('\n');
}

export function videoEmbedCardHtml(videoID: number): string {
  return [
    `<figure class="sl-md-video-card" contenteditable="false" data-video-id="${videoID}">`,
    '  <span class="sl-md-video-card__icon" aria-hidden="true">▶</span>',
    '  <span class="sl-md-video-card__body">',
    `    <strong>集市视频 #${videoID}</strong>`,
    '    <small>阅读页加载播放器</small>',
    '  </span>',
    '</figure>',
  ].join('\n');
}
