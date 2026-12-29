import { describe, expect, it } from 'vitest';
import {
  SESSION_ATTACHMENT_MAX_BASE64_LENGTH,
  SESSION_ATTACHMENT_MAX_BYTES,
  SESSION_ATTACHMENT_MAX_COUNT,
  SESSION_ATTACHMENT_MAX_TOTAL_BYTES,
  SESSION_EVENT_SCHEMA_VERSION,
  parseSessionEventInput,
  reduceSessionEvents,
  sessionAttachmentInputSchema,
  sessionAttachmentMetaSchema,
  sessionSendInputSchema,
  sessionStartInputSchema,
  type SessionEventEnvelope
} from '../src/index.js';

const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');

describe('core: session attachment contracts', () => {
  it('accepts text, image, audio and binary attachments in strict shape', () => {
    expect(
      sessionAttachmentInputSchema.parse({
        kind: 'text',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: 5,
        text: 'hello',
        path: 'C:\\tmp\\notes.txt'
      })
    ).toMatchObject({ kind: 'text', text: 'hello' });
    expect(
      sessionAttachmentInputSchema.parse({
        kind: 'image',
        name: 'diagram.png',
        mimeType: 'image/png',
        size: 4,
        data: PNG_BASE64
      })
    ).toMatchObject({ kind: 'image', data: PNG_BASE64 });
    expect(
      sessionAttachmentInputSchema.safeParse({
        kind: 'audio',
        name: 'clip.mp3',
        mimeType: 'audio/mpeg',
        size: 4,
        data: PNG_BASE64
      }).success
    ).toBe(true);
    expect(
      sessionAttachmentInputSchema.safeParse({
        kind: 'binary',
        name: 'archive.zip',
        mimeType: 'application/zip',
        size: 4,
        data: PNG_BASE64
      }).success
    ).toBe(true);
    expect(
      sessionAttachmentInputSchema.safeParse({
        kind: 'image',
        name: 'bad.png',
        mimeType: 'image/png',
        size: 4,
        data: 'not base64!'
      }).success
    ).toBe(false);
    expect(
      sessionAttachmentInputSchema.safeParse({
        kind: 'image',
        name: 'x.png',
        mimeType: 'image/png',
        size: 4,
        data: PNG_BASE64,
        text: 'unexpected'
      }).success
    ).toBe(false);
  });

  it('enforces per-file, text, count and total limits', () => {
    expect(
      sessionAttachmentInputSchema.safeParse({
        kind: 'binary',
        name: 'big.bin',
        mimeType: 'application/octet-stream',
        size: SESSION_ATTACHMENT_MAX_BYTES + 1,
        data: 'AAAA'
      }).success
    ).toBe(false);
    expect(SESSION_ATTACHMENT_MAX_BASE64_LENGTH).toBe(
      Math.ceil(SESSION_ATTACHMENT_MAX_BYTES / 3) * 4
    );
    expect(
      sessionAttachmentInputSchema.safeParse({
        kind: 'image',
        name: 'huge.png',
        mimeType: 'image/png',
        size: 4,
        data: 'A'.repeat(SESSION_ATTACHMENT_MAX_BASE64_LENGTH + 4)
      }).success
    ).toBe(false);

    const oneFile = (index: number, size = 10) => ({
      kind: 'binary' as const,
      name: `file-${index}.bin`,
      mimeType: 'application/octet-stream',
      size,
      data: 'AAAA'
    });
    const tooMany = Array.from({ length: SESSION_ATTACHMENT_MAX_COUNT + 1 }, (_, i) => oneFile(i));
    expect(
      sessionSendInputSchema.safeParse({ sessionId: 's1', text: 'hi', attachments: tooMany }).success
    ).toBe(false);

    const half = SESSION_ATTACHMENT_MAX_BYTES;
    const overTotal = [
      { ...oneFile(1, half) },
      { ...oneFile(2, half) },
      { ...oneFile(3, SESSION_ATTACHMENT_MAX_TOTAL_BYTES - half * 2 + 1) }
    ];
    expect(SESSION_ATTACHMENT_MAX_TOTAL_BYTES).toBeGreaterThanOrEqual(half * 2);
    expect(
      sessionSendInputSchema.safeParse({ sessionId: 's1', text: 'hi', attachments: overTotal }).success
    ).toBe(false);
  });

  it('allows attachment-only sends and starts but rejects empty text with empty attachments', () => {
    const image = {
      kind: 'image' as const,
      name: 'diagram.png',
      mimeType: 'image/png',
      size: 4,
      data: PNG_BASE64
    };
    expect(
      sessionSendInputSchema.safeParse({ sessionId: 's1', text: '', attachments: [image] }).success
    ).toBe(true);
    expect(sessionSendInputSchema.safeParse({ sessionId: 's1', text: '' }).success).toBe(false);
    expect(
      sessionSendInputSchema.safeParse({ sessionId: 's1', text: '   ', attachments: [] }).success
    ).toBe(false);
    expect(sessionSendInputSchema.safeParse({ sessionId: 's1', text: '  ' }).success).toBe(false);
    expect(
      sessionStartInputSchema.safeParse({ taskId: 't1', attachments: [image] }).success
    ).toBe(true);
    expect(sessionStartInputSchema.safeParse({ taskId: 't1', prompt: '' }).success).toBe(true);
  });

  it('persists attachment metadata on message.completed events without leaking payloads', () => {
    const attachments = [
      { kind: 'image', name: 'diagram.png', mimeType: 'image/png', size: 4 },
      { kind: 'text', name: 'notes.txt', mimeType: 'text/plain', size: 12 }
    ];
    expect(sessionAttachmentMetaSchema.safeParse({ ...attachments[0], data: 'AAAA' }).success).toBe(
      false
    );
    const parsed = parseSessionEventInput({
      origin: 'acp_live',
      type: 'message.completed',
      payload: { role: 'user', messageId: 'u1', text: '', attachments }
    });
    expect(parsed.payload).toMatchObject({ role: 'user', text: '', attachments });
    expect(() =>
      parseSessionEventInput({
        origin: 'acp_live',
        type: 'message.completed',
        payload: {
          role: 'user',
          messageId: 'u1',
          text: 'hi',
          attachments: [{ ...attachments[0], extra: 1 }]
        }
      })
    ).toThrow();
  });

  it('reduces attachments into the user transcript item data', () => {
    const attachments = [{ kind: 'image' as const, name: 'diagram.png', mimeType: 'image/png', size: 4 }];
    const envelopes: SessionEventEnvelope[] = [
      {
        sessionId: 's1',
        seq: 1,
        eventId: 'evt-001',
        origin: 'acp_live',
        type: 'message.completed',
        payload: { role: 'user', messageId: 'u1', text: '', attachments },
        schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
        createdAt: '2026-12-25T05:00:00.000Z'
      }
    ];
    const state = reduceSessionEvents('s1', envelopes);
    expect(state.skippedEvents).toBe(0);
    const item = state.transcriptItems.find((entry) => entry.kind === 'user_message');
    expect(item?.text).toBe('');
    expect(item?.data).toMatchObject({ attachments });
  });
});
