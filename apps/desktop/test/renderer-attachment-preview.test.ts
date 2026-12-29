import { afterEach, describe, expect, it } from 'vitest';
import {
  SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH,
  SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH
} from '@cotask/core';
import {
  buildAttachmentPreview,
  dataUrlToBlob,
  fileExtensionOf,
  formatAttachmentSize,
  isDocumentPreviewAttachment,
  isPreviewableAttachment,
  isTextLikeMimeType
} from '../src/renderer/lib/attachment-preview';

const encoder = new TextEncoder();

function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

function buildStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBuffer, eocd]));
}

const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;

afterEach(() => {
  if (originalLocalStorage === undefined) {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  } else {
    (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
  }
});

describe('renderer: attachment preview helpers', () => {
  it('classifies file extensions, sizes and text-like MIME types', () => {
    expect(fileExtensionOf('report.PDF')).toBe('pdf');
    expect(fileExtensionOf('archive.tar.gz')).toBe('gz');
    expect(fileExtensionOf('.env')).toBe('');
    expect(fileExtensionOf('noext')).toBe('');
    expect(formatAttachmentSize(512)).toBe('512 B');
    expect(formatAttachmentSize(2048)).toBe('2.0 KB');
    expect(formatAttachmentSize(1536 * 1024)).toBe('1.5 MB');
    expect(isTextLikeMimeType('text/plain')).toBe(true);
    expect(isTextLikeMimeType('application/json')).toBe(true);
    expect(isTextLikeMimeType('image/png')).toBe(false);
  });

  it('decides which attachments can be previewed', () => {
    expect(isDocumentPreviewAttachment({ kind: 'text', name: 'a.bin', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isDocumentPreviewAttachment({ kind: 'binary', name: 'report.pdf', mimeType: 'application/pdf' })).toBe(true);
    expect(isDocumentPreviewAttachment({ kind: 'binary', name: 'plan.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toBe(true);
    expect(isDocumentPreviewAttachment({ kind: 'binary', name: 'slides.pptx', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isDocumentPreviewAttachment({ kind: 'binary', name: 'sheet.xlsx', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isDocumentPreviewAttachment({ kind: 'binary', name: 'data.json', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isDocumentPreviewAttachment({ kind: 'binary', name: 'archive.zip', mimeType: 'application/zip' })).toBe(false);
    expect(isDocumentPreviewAttachment({ kind: 'image', name: 'diagram.png', mimeType: 'image/png' })).toBe(false);
    expect(
      isPreviewableAttachment({
        kind: 'image',
        name: 'diagram.png',
        mimeType: 'image/png',
        size: 4,
        preview: 'data:image/webp;base64,UklGRg=='
      })
    ).toBe(true);
    expect(isPreviewableAttachment({ kind: 'image', name: 'diagram.png', mimeType: 'image/png', size: 4 })).toBe(false);
    expect(isPreviewableAttachment({ kind: 'binary', name: 'archive.zip', mimeType: 'application/zip', size: 4 })).toBe(false);
  });

  it('builds bounded text and PDF previews', async () => {
    const longText = '字'.repeat(SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH + 500);
    const textPreview = await buildAttachmentPreview({
      bytes: bytesOf(longText),
      mimeType: 'text/plain',
      name: 'notes.txt',
      kind: 'text',
      text: longText
    });
    expect(textPreview.textPreview).toHaveLength(SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH);
    expect(textPreview.preview).toBeUndefined();

    const pdfBase64 = Buffer.from('%PDF-1.4\nhello').toString('base64');
    const pdfPreview = await buildAttachmentPreview({
      bytes: new Uint8Array(),
      mimeType: 'application/pdf',
      name: 'report.pdf',
      kind: 'binary',
      data: pdfBase64
    });
    expect(pdfPreview.preview).toBe(`data:application/pdf;base64,${pdfBase64}`);
    expect(pdfPreview.preview!.length).toBeLessThanOrEqual(SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH);

    const invalidPdf = await buildAttachmentPreview({
      bytes: new Uint8Array(),
      mimeType: 'application/pdf',
      name: 'broken.pdf',
      kind: 'binary',
      data: 'not-base64!!'
    });
    expect(invalidPdf).toEqual({});

    const fallbackText = await buildAttachmentPreview({
      bytes: bytesOf('plain source'),
      mimeType: 'application/octet-stream',
      name: 'config.yaml',
      kind: 'binary'
    });
    expect(fallbackText.textPreview).toBe('plain source');

    const binary = await buildAttachmentPreview({
      bytes: new Uint8Array([0, 1, 2, 3]),
      mimeType: 'application/zip',
      name: 'archive.zip',
      kind: 'binary'
    });
    expect(binary).toEqual({});
    const imageInNode = await buildAttachmentPreview({
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      mimeType: 'image/png',
      name: 'diagram.png',
      kind: 'image'
    });
    expect(imageInNode).toEqual({});
  });

  it('extracts plain text from docx, pptx and xlsx archives within bounds', async () => {
    const docx = buildStoredZip([
      {
        name: 'word/document.xml',
        content:
          '<w:document><w:body><w:p><w:r><w:t>第一段内容</w:t></w:r></w:p><w:p><w:r><w:t>第二段 &amp; 备注</w:t></w:r></w:p></w:body></w:document>'
      }
    ]);
    const docxPreview = await buildAttachmentPreview({
      bytes: docx,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      name: '方案.docx',
      kind: 'binary'
    });
    expect(docxPreview.textPreview).toContain('第一段内容');
    expect(docxPreview.textPreview).toContain('第二段 & 备注');

    const pptx = buildStoredZip([
      { name: 'ppt/slides/slide10.xml', content: '<p:sld><a:p><a:t>第十页</a:t></a:p></p:sld>' },
      { name: 'ppt/slides/slide2.xml', content: '<p:sld><a:p><a:t>第二页</a:t></a:p></p:sld>' }
    ]);
    const pptxPreview = await buildAttachmentPreview({
      bytes: pptx,
      mimeType: 'application/octet-stream',
      name: '汇报.pptx',
      kind: 'binary'
    });
    expect(pptxPreview.textPreview).toContain('第二页');
    expect(pptxPreview.textPreview).toContain('第十页');
    expect(pptxPreview.textPreview!.indexOf('第二页')).toBeLessThan(pptxPreview.textPreview!.indexOf('第十页'));

    const xlsx = buildStoredZip([
      {
        name: 'xl/sharedStrings.xml',
        content: '<sst><si><t>姓名</t></si><si><t>张三</t></si></sst>'
      }
    ]);
    const xlsxPreview = await buildAttachmentPreview({
      bytes: xlsx,
      mimeType: 'application/octet-stream',
      name: '名单.xlsx',
      kind: 'binary'
    });
    expect(xlsxPreview.textPreview).toContain('姓名');
    expect(xlsxPreview.textPreview).toContain('张三');

    const notZip = await buildAttachmentPreview({
      bytes: bytesOf('not a zip'),
      mimeType: 'application/octet-stream',
      name: 'broken.docx',
      kind: 'binary'
    });
    expect(notZip).toEqual({});
  });

  it('converts preview data URLs into blobs safely', () => {
    const blob = dataUrlToBlob('data:application/pdf;base64,JVBERi0xLjQ=');
    expect(blob?.type).toBe('application/pdf');
    expect(blob?.size).toBe(8);
    expect(dataUrlToBlob('data:text/plain;base64,!!!')).toBeNull();
    expect(dataUrlToBlob('https://example.com/a.pdf')).toBeNull();
  });
});
