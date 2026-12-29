import {
  SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH,
  SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH,
  type SessionAttachmentKind
} from '@cotask/core';

export interface AttachmentPreviewLike {
  name: string;
  mimeType: string;
  size: number;
  kind: SessionAttachmentKind;
  preview?: string;
  textPreview?: string;
}

export interface AttachmentPreviewResult {
  preview?: string;
  textPreview?: string;
}

export interface AttachmentPreviewInput {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
  kind: SessionAttachmentKind;
  text?: string;
  data?: string;
}

const TEXT_PREVIEW_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'log', 'xml', 'yaml', 'yml',
  'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'java', 'go', 'rs', 'sql', 'sh', 'bash', 'bat', 'ps1', 'vue', 'svelte',
  'toml', 'ini', 'env', 'conf', 'cfg'
]);

const PDF_MIME_PATTERN = /^data:application\/pdf;base64,[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_PREVIEW_PATTERN = /^data:image\/(png|jpeg|webp|gif|bmp);base64,[A-Za-z0-9+/]+={0,2}$/;
const OFFICE_ZIP_EXTENSIONS = new Set(['docx', 'pptx', 'xlsx']);
const OFFICE_ENTRY_MAX_BYTES = 4_000_000;
const OFFICE_ZIP_MAX_ENTRIES = 4000;
const IMAGE_PREVIEW_ATTEMPTS = [
  { maxEdge: 1024, quality: 0.82 },
  { maxEdge: 768, quality: 0.7 },
  { maxEdge: 512, quality: 0.6 }
] as const;

export function fileExtensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  if (index <= 0 || index === name.length - 1) return '';
  return name.slice(index + 1).toLowerCase();
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isTextLikeMimeType(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return lower.startsWith('text/') || lower === 'application/json' || lower === 'application/xml' || lower === 'application/javascript';
}

export function isDocumentPreviewAttachment(
  attachment: Pick<AttachmentPreviewLike, 'kind' | 'name' | 'mimeType'>
): boolean {
  if (attachment.kind === 'text') return true;
  if (attachment.kind === 'image') return false;
  const extension = fileExtensionOf(attachment.name);
  if (extension === 'pdf' || OFFICE_ZIP_EXTENSIONS.has(extension)) return true;
  if (TEXT_PREVIEW_EXTENSIONS.has(extension)) return true;
  const mimeType = attachment.mimeType.toLowerCase();
  return mimeType === 'application/pdf' || isTextLikeMimeType(mimeType);
}

export function isPreviewableAttachment(attachment: AttachmentPreviewLike): boolean {
  if (attachment.kind === 'image') return Boolean(attachment.preview);
  return isDocumentPreviewAttachment(attachment);
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)?;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  const payload = match?.[2];
  if (!payload) return null;
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new Blob([bytes], { type: match[1] ?? 'application/octet-stream' });
  } catch {
    return null;
  }
}

export async function buildAttachmentPreview(input: AttachmentPreviewInput): Promise<AttachmentPreviewResult> {
  if (input.kind === 'image') {
    const preview = await buildImagePreview(input.bytes, input.mimeType);
    return preview ? { preview } : {};
  }
  if (input.kind === 'text') {
    const textPreview = input.text?.slice(0, SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH);
    return textPreview ? { textPreview } : {};
  }
  const extension = fileExtensionOf(input.name);
  if (extension === 'pdf' || input.mimeType.toLowerCase() === 'application/pdf') {
    const data = input.data;
    if (!data) return {};
    const preview = `data:application/pdf;base64,${data}`;
    if (preview.length <= SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH && PDF_MIME_PATTERN.test(preview)) {
      return { preview };
    }
    return {};
  }
  if (OFFICE_ZIP_EXTENSIONS.has(extension)) {
    const textPreview = await extractOfficeText(input.bytes, extension);
    if (textPreview) return { textPreview: textPreview.slice(0, SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH) };
    return {};
  }
  if (TEXT_PREVIEW_EXTENSIONS.has(extension) || isTextLikeMimeType(input.mimeType)) {
    const textPreview = decodeUtf8(input.bytes).slice(0, SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH);
    return textPreview ? { textPreview } : {};
  }
  return {};
}

async function buildImagePreview(bytes: Uint8Array, mimeType: string): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType || 'application/octet-stream' });
  const decoded = await decodeImage(blob);
  if (!decoded) return undefined;
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    for (const attempt of IMAGE_PREVIEW_ATTEMPTS) {
      const scale = Math.min(1, attempt.maxEdge / Math.max(decoded.width, decoded.height));
      const width = Math.max(1, Math.round(decoded.width * scale));
      const height = Math.max(1, Math.round(decoded.height * scale));
      canvas.width = width;
      canvas.height = height;
      context.clearRect(0, 0, width, height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(decoded.source, 0, 0, width, height);
      let dataUrl: string;
      try {
        dataUrl = canvas.toDataURL('image/webp', attempt.quality);
      } catch {
        continue;
      }
      if (dataUrl.length <= SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH && IMAGE_PREVIEW_PATTERN.test(dataUrl)) {
        return dataUrl;
      }
    }
    return undefined;
  } finally {
    decoded.cleanup();
  }
}

interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
  cleanup: () => void;
}

async function decodeImage(blob: Blob): Promise<DecodedImage | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          width: bitmap.width,
          height: bitmap.height,
          source: bitmap,
          cleanup: () => bitmap.close()
        };
      }
      bitmap.close();
    } catch {
      // Fall through to HTMLImageElement decoding.
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined') return null;
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('image decode failed'));
      image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('empty image');
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      source: image,
      cleanup: () => URL.revokeObjectURL(url)
    };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  const minimumEocd = 22;
  if (bytes.length < minimumEocd) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scanFloor = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let offset = bytes.length - minimumEocd; offset >= scanFloor; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return [];
  const totalEntries = Math.min(view.getUint16(eocd + 10, true), OFFICE_ZIP_MAX_ENTRIES);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (directoryOffset + directorySize > bytes.length) return [];
  const entries: ZipEntry[] = [];
  let offset = directoryOffset;
  for (let index = 0; index < totalEntries && offset + 46 <= bytes.length; index += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    if (offset + 46 + nameLength > bytes.length) break;
    const name = new TextDecoder('utf-8').decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function readZipEntryText(bytes: Uint8Array, entry: ZipEntry): Promise<string | null> {
  if (entry.compressedSize > OFFICE_ENTRY_MAX_BYTES || entry.uncompressedSize > OFFICE_ENTRY_MAX_BYTES) return null;
  if (entry.localHeaderOffset + 30 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.localHeaderOffset, true) !== 0x04034b50) return null;
  const nameLength = view.getUint16(entry.localHeaderOffset + 26, true);
  const extraLength = view.getUint16(entry.localHeaderOffset + 28, true);
  const start = entry.localHeaderOffset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > bytes.length) return null;
  const compressed = bytes.subarray(start, end);
  let raw: Uint8Array;
  if (entry.method === 0) {
    raw = compressed;
  } else if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') return null;
    try {
      const stream = new Blob([compressed as unknown as BlobPart])
        .stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      const buffer = await new Response(stream).arrayBuffer();
      if (buffer.byteLength > OFFICE_ENTRY_MAX_BYTES) return null;
      raw = new Uint8Array(buffer);
    } catch {
      return null;
    }
  } else {
    return null;
  }
  return new TextDecoder('utf-8').decode(raw);
}

function decodeXmlEntities(value: string): string {
  const fromCodePoint = (code: number): string => {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
    try {
      return String.fromCodePoint(code);
    } catch {
      return '';
    }
  };
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function xmlToText(xml: string): string {
  const withBreaks = xml
    .replace(/<\/(?:w:p|a:p|w:tr|a:tr|row|si|text:p)>/g, '\n')
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<a:br\b[^>]*\/>/g, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeXmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractOfficeText(bytes: Uint8Array, extension: string): Promise<string | undefined> {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return undefined;
  const entries = readZipEntries(bytes);
  if (entries.length === 0) return undefined;
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const readEntry = async (name: string): Promise<string> => {
    const entry = byName.get(name);
    if (!entry) return '';
    return (await readZipEntryText(bytes, entry)) ?? '';
  };
  const sections: string[] = [];
  if (extension === 'docx') {
    const documentXml = await readEntry('word/document.xml');
    if (documentXml) sections.push(xmlToText(documentXml));
  } else if (extension === 'pptx') {
    const slides = entries
      .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name))
      .sort((left, right) => {
        const leftIndex = Number(/slide(\d+)\.xml$/.exec(left.name)?.[1] ?? 0);
        const rightIndex = Number(/slide(\d+)\.xml$/.exec(right.name)?.[1] ?? 0);
        return leftIndex - rightIndex;
      })
      .slice(0, 60);
    for (const slide of slides) {
      const xml = await readZipEntryText(bytes, slide);
      const text = xml ? xmlToText(xml) : '';
      if (text) sections.push(text);
      if (sections.join('\n\n').length >= SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH) break;
    }
  } else if (extension === 'xlsx') {
    const sharedStrings = await readEntry('xl/sharedStrings.xml');
    if (sharedStrings) sections.push(xmlToText(sharedStrings));
    if (sections.join('\n\n').trim().length === 0) {
      const sheets = entries
        .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, 3);
      for (const sheet of sheets) {
        const xml = await readZipEntryText(bytes, sheet);
        const text = xml ? xmlToText(xml) : '';
        if (text) sections.push(text);
        if (sections.join('\n\n').length >= SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH) break;
      }
    }
  }
  const combined = sections.join('\n\n').trim();
  return combined || undefined;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}
