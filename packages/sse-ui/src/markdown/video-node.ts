import { Node, mergeAttributes } from '@tiptap/core';
import type { DOMOutputSpec } from '@tiptap/pm/model';

export type VideoEmbedRenderMode = {
  readonly?: boolean;
};

export function renderVideoEmbedNodeHtml(
  videoID: number,
  { readonly = false }: VideoEmbedRenderMode = {},
): DOMOutputSpec | null {
  if (!Number.isInteger(videoID) || videoID <= 0) return null;

  if (readonly) {
    return [
      'iframe',
      {
        class: 'sl-md-video-embed',
        src: `https://ssemarket.cn/embed/video/${videoID}`,
        title: `SSE Market 视频 ${videoID}`,
        loading: 'lazy',
        sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups',
        allow: 'fullscreen; picture-in-picture',
        referrerpolicy: 'strict-origin-when-cross-origin',
      },
    ];
  }

  return [
    'figure',
    mergeAttributes(
      {
        class: 'sl-md-video-card',
        contenteditable: 'false',
        'data-video-id': videoID,
      },
    ),
    ['span', { class: 'sl-md-video-card__icon', 'aria-hidden': 'true' }, '▶'],
    [
      'span',
      { class: 'sl-md-video-card__body' },
      ['strong', {}, `集市视频 #${videoID}`],
      ['small', {}, '阅读页加载播放器'],
    ],
  ];
}

export const VideoEmbed = Node.create<{ readonly?: boolean }>({
  name: 'videoEmbed',
  group: 'block',
  atom: true,
  selectable: true,

  addOptions() {
    return { readonly: false };
  },

  addAttributes() {
    return {
      videoID: {
        default: null,
        parseHTML: (element) => Number(element.getAttribute('data-video-id')),
        renderHTML: (attributes) => ({ 'data-video-id': attributes.videoID }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-video-id]' }];
  },

  renderHTML({ node }) {
    return (
      renderVideoEmbedNodeHtml(Number(node.attrs.videoID), this.options) ?? [
        'figure',
        { class: 'sl-md-video-card', contenteditable: 'false', 'data-video-id': '' },
      ]
    );
  },
});
