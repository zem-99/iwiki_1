/**
 * 简历导出 PDF：直接在浏览器里排版出一份 A4 矢量 PDF，不走浏览器打印。
 *
 * 为什么不用 window.print()：
 *  - 打印会带上浏览器自己的页眉页脚（URL、日期、页码），还会打印页面背景；
 *  - 打印结果依赖用户对话框里的设置（缩放、纸张、边距），同一份简历能打出好几种样子。
 *
 * 这里用 pdf-lib + fontkit 把简历排版成真正的 PDF：白底黑字、可选中可搜索的文本、
 * 中文字体按用到的字子集嵌入（几十 KB），与阅读端看到的版式一一对应。
 */
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, type PDFImage, type PDFPage, rgb } from 'pdf-lib';
import { parseResumeConfig, type ResumeConfig } from '@/types/resume';

/** A4 尺寸（pt） */
const PAGE = { width: 595.28, height: 841.89 };
/** 断行机会：空白、连字符、斜杠，以及中日韩文字（逐字可断） */
const BREAKABLE = /[\s\-/⺀-鿿　-〿＀-￯]/;
const MARGIN = { top: 46, right: 46, bottom: 46, left: 46 };
const CONTENT_WIDTH = PAGE.width - MARGIN.left - MARGIN.right;

const SIZE = {
  name: 20,
  contact: 8.6,
  section: 11.4,
  entry: 9.9,
  body: 9.4,
  line: 13.4,
};
const INK = rgb(0.06, 0.09, 0.16); // #111827
const SOFT_INK = rgb(0.22, 0.25, 0.31); // #374151
const PHOTO = { width: 74, height: 96 };

/** 字体只按需拉取一次；中文字体较大，放在 public 里懒加载，不占首屏包体 */
const FONT_URL = `${import.meta.env.BASE_URL}fonts/resume-cjk.ttf`;
let fontBytes: ArrayBuffer | null = null;

async function loadFontBytes(): Promise<ArrayBuffer> {
  if (fontBytes) return fontBytes;
  const response = await fetch(FONT_URL);
  if (!response.ok) throw new Error('中文字体加载失败，无法导出 PDF');
  fontBytes = await response.arrayBuffer();
  return fontBytes;
}

/* ------------------------------------------------------------------ */
/* 图片：照片按原格式嵌入；webp 等浏览器格式先转成 PNG 再嵌入          */
/* ------------------------------------------------------------------ */
async function loadImage(doc: PDFDocument, url: string): Promise<PDFImage | null> {
  try {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) return null;
    let blob = await response.blob();
    if (blob.type !== 'image/png' && blob.type !== 'image/jpeg') {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!converted) return null;
      blob = converted;
    }
    const bytes = await blob.arrayBuffer();
    return blob.type === 'image/jpeg' ? doc.embedJpg(bytes) : doc.embedPng(bytes);
  } catch {
    return null;
  }
}

/** 字体里没有的排版符号退成等价写法，避免简历里出现凭空消失的字符 */
const FALLBACK: Record<string, string> = {
  '–': '-', '—': '-', '‒': '-', '−': '-', '－': '-',
  '’': "'", '‘': "'", '“': '"', '”': '"',
  '…': '...', '　': ' ', ' ': ' ', '×': 'x', '≥': '>=', '≤': '<=',
};

/* ------------------------------------------------------------------ */
/* 排版引擎                                                            */
/* ------------------------------------------------------------------ */
class ResumeWriter {
  private page: PDFPage;
  private y = 0;
  /** 字体里没有的字符（emoji、生僻符号等）先剔除或退成等价写法，否则 pdf-lib 编码时会抛错 */
  private supported = new Map<string, string>();

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
  ) {
    this.page = doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - MARGIN.top;
  }

  text(value: string | undefined): string {
    if (!value) return '';
    let out = '';
    for (const char of String(value)) {
      const resolved = this.pick(char);
      if (resolved) out += resolved;
    }
    return out.replace(/\t/g, '    ');
  }

  private pick(char: string): string {
    const cached = this.supported.get(char);
    if (cached !== undefined) return cached;
    const result = this.measure(char) ? char : this.measure(FALLBACK[char] ?? '') ? FALLBACK[char] : '';
    this.supported.set(char, result);
    return result;
  }

  private measure(char: string): boolean {
    if (!char) return false;
    try {
      this.font.widthOfTextAtSize(char, 10);
      return true;
    } catch {
      return false;
    }
  }

  width(value: string, size: number): number {
    return value ? this.font.widthOfTextAtSize(value, size) : 0;
  }

  /**
   * 断行：中文逐字可断，西文只在空格、连字符处断。
   * indent 只作用于首行（用于「标签：内容」和项目符号的悬挂缩进）。
   */
  wrap(value: string, size: number, maxWidth: number, indent = 0): string[] {
    const lines: string[] = [];
    for (const paragraph of this.text(value).split(/\r\n|\r|\n/)) {
      let line = '';
      let breakAt = -1;
      let first = true;
      const flush = () => {
        const cut = breakAt > 0 ? breakAt : line.length;
        lines.push(line.slice(0, cut).replace(/[ \t]+$/, ''));
        line = line.slice(cut).replace(/^[ \t]+/, '');
        breakAt = -1;
        first = false;
      };
      for (const char of paragraph) {
        const available = maxWidth - (first ? indent : 0);
        if (line && this.width(line + char, size) > available) flush();
        line += char;
        if (BREAKABLE.test(char)) breakAt = line.length;
      }
      lines.push(line);
    }
    return lines;
  }

  /** 落笔：bold 用「描两遍」的假粗体，中文字体只有一个字重 */
  draw(value: string, x: number, y: number, size: number, color = INK, bold = false) {
    if (!value) return;
    this.page.drawText(value, { x, y, size, font: this.font, color });
    if (bold) this.page.drawText(value, { x: x + 0.34, y, size, font: this.font, color });
  }

  drawRight(value: string, right: number, y: number, size: number, color = INK, bold = false) {
    this.draw(value, right - this.width(value, size), y, size, color, bold);
  }

  drawCentered(value: string, y: number, size: number, color = INK, bold = false) {
    this.draw(value, (PAGE.width - this.width(value, size)) / 2, y, size, color, bold);
  }

  get cursor(): number {
    return this.y;
  }

  advance(delta: number) {
    this.y -= delta;
  }

  /** 剩余空间不够就翻页 */
  ensure(height: number) {
    if (this.y - height < MARGIN.bottom) this.newPage();
  }

  private newPage() {
    this.page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - MARGIN.top;
  }

  rule(y: number) {
    this.page.drawLine({
      start: { x: MARGIN.left, y },
      end: { x: PAGE.width - MARGIN.right, y },
      thickness: 0.9,
      color: INK,
    });
  }

  photo(image: PDFImage) {
    this.page.drawImage(image, {
      x: PAGE.width - MARGIN.right - PHOTO.width,
      y: this.y - PHOTO.height,
      width: PHOTO.width,
      height: PHOTO.height,
    });
  }
}

/* ------------------------------------------------------------------ */
/* 简历排版                                                            */
/* ------------------------------------------------------------------ */
function writeHeader(writer: ResumeWriter, resume: ResumeConfig, photo: PDFImage | null) {
  const top = writer.cursor;
  if (photo) writer.photo(photo);

  const name = writer.text(resume.profile.name) || '未命名简历';
  writer.drawCentered(name, top - SIZE.name, SIZE.name, INK, true);

  const contacts = resume.contacts
    .map((contact) => writer.text(contact.text).trim())
    .filter(Boolean)
    .join('   ·   ');
  let used = 0;
  if (contacts) {
    for (const line of writer.wrap(contacts, SIZE.contact, CONTENT_WIDTH)) {
      writer.drawCentered(line, top - SIZE.name - 15 - used, SIZE.contact, SOFT_INK);
      used += SIZE.contact + 3.4;
    }
  }
  // 有照片时抬头至少要留出照片的高度，没照片就别留空
  const headerHeight = SIZE.name + 15 + used + 12;
  writer.advance(photo ? Math.max(PHOTO.height + 14, headerHeight) : headerHeight);
}

/** 分区标题：标题 + 下横线 */
function writeSectionTitle(writer: ResumeWriter, title: string) {
  const text = writer.text(title).trim();
  if (!text) return;
  writer.draw(text, MARGIN.left, writer.cursor - SIZE.section, SIZE.section, INK, true);
  writer.advance(SIZE.section + 5);
  writer.rule(writer.cursor);
  writer.advance(11);
}

function writeEntry(writer: ResumeWriter, entry: ResumeConfig['sections'][number]['items'][number]) {
  const size = SIZE.entry;
  const line = SIZE.line;

  if (entry.type === 'item') {
    const title = writer.text(entry.title).trim();
    const subtitle = writer.text(entry.subtitle).trim();
    const titleWidth = CONTENT_WIDTH - (subtitle ? writer.width(subtitle, size) + 12 : 0);
    const titleLines = writer.wrap(title, size, titleWidth);
    writer.ensure(line * titleLines.length + 18);
    titleLines.forEach((text, index) => {
      const y = writer.cursor - size;
      writer.draw(text, MARGIN.left, y, size, INK, true);
      if (index === 0 && subtitle) writer.drawRight(subtitle, PAGE.width - MARGIN.right, y, size, SOFT_INK);
      writer.advance(line);
    });

    const detail = writer.text(entry.detail).trim();
    const period = writer.text(entry.period).trim();
    if (detail || period) {
      writer.ensure(line);
      const y = writer.cursor - SIZE.body;
      writer.draw(detail, MARGIN.left, y, SIZE.body, SOFT_INK);
      if (period) writer.drawRight(period, PAGE.width - MARGIN.right, y, SIZE.body, SOFT_INK);
      writer.advance(Math.max(line, SIZE.body + 3.6));
    }
    if (entry.text?.trim()) writeParagraph(writer, entry.text, { indent: 0 });
    writer.advance(3.2);
    return;
  }

  if (entry.type === 'desc') {
    const label = writer.text(entry.title).trim();
    const labelText = label ? `${label}：` : '';
    const indent = writer.width(labelText, SIZE.body);
    const lines = writer.wrap(entry.text ?? '', SIZE.body, CONTENT_WIDTH, indent);
    writer.ensure(line * lines.length + 4);
    lines.forEach((text, index) => {
      const y = writer.cursor - SIZE.body;
      if (index === 0 && labelText) writer.draw(labelText, MARGIN.left, y, SIZE.body, INK, true);
      writer.draw(text, MARGIN.left + (index === 0 ? indent : 0), y, SIZE.body, SOFT_INK);
      writer.advance(line);
    });
    writer.advance(1.4);
    return;
  }

  writeParagraph(writer, entry.text ?? '', { indent: 12, marker: '·' });
  writer.advance(1.4);
}

function writeParagraph(writer: ResumeWriter, value: string, options: { indent: number; marker?: string }) {
  const lines = writer.wrap(value ?? '', SIZE.body, CONTENT_WIDTH, options.indent);
  writer.ensure(SIZE.line * lines.length + 4);
  lines.forEach((text, index) => {
    const y = writer.cursor - SIZE.body;
    if (index === 0 && options.marker) writer.draw(options.marker, MARGIN.left + 2, y, SIZE.body, SOFT_INK);
    writer.draw(text, MARGIN.left + options.indent, y, SIZE.body, SOFT_INK);
    writer.advance(SIZE.line);
  });
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */
export interface ResumePdfResult {
  bytes: Uint8Array;
  filename: string;
}

export function safePdfName(title: string): string {
  const cleaned = title.trim().replace(/[\\/:*?"<>|\s-]/g, '_').slice(0, 80);
  return `${cleaned || '简历'}.pdf`;
}

/** 生成简历 PDF 字节；调用方负责下载或预览 */
export async function buildResumePdf(
  config: Record<string, unknown> | undefined,
  title: string,
): Promise<ResumePdfResult> {
  const resume = parseResumeConfig(config);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await loadFontBytes(), { subset: true });
  const writer = new ResumeWriter(doc, font);

  const photo = resume.profile.photoUrl ? await loadImage(doc, resume.profile.photoUrl) : null;
  writeHeader(writer, resume, photo);

  for (const section of resume.sections) {
    // 分区标题不要单独留在页尾：至少预留标题 + 一条内容的高度
    const hasItems = section.items.length > 0;
    writer.ensure(SIZE.section + 30 + (hasItems ? SIZE.line * 2 : 0));
    writeSectionTitle(writer, section.title);
    for (const entry of section.items) writeEntry(writer, entry);
    writer.advance(2);
  }

  doc.setTitle(title || '简历');
  doc.setProducer('iWiki 简历导出');
  return { bytes: await doc.save(), filename: safePdfName(title || '简历') };
}

/** 生成并下载 */
export async function exportResumePdf(config: Record<string, unknown> | undefined, title: string): Promise<void> {
  const { bytes, filename } = await buildResumePdf(config, title);
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
