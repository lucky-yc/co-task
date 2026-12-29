import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { FileText, Image as ImageIcon, X } from 'lucide-react';
import { ModalContent } from './ModalContent';
import {
  dataUrlToBlob,
  fileExtensionOf,
  formatAttachmentSize,
  type AttachmentPreviewLike
} from '../lib/attachment-preview';

interface AttachmentPreviewDialogProps {
  attachment: AttachmentPreviewLike | null;
  onClose: () => void;
}

const KIND_LABELS: Record<AttachmentPreviewLike['kind'], string> = {
  image: '图片',
  text: '文本',
  audio: '音频',
  binary: '文件'
};

export function AttachmentPreviewDialog({ attachment, onClose }: AttachmentPreviewDialogProps) {
  if (!attachment) return null;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent
          className="ui-modal attachment-preview"
          data-testid="attachment-preview-dialog"
          aria-describedby={undefined}
        >
          <AttachmentPreviewBody attachment={attachment} />
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function AttachmentPreviewBody({ attachment }: { attachment: AttachmentPreviewLike }) {
  const mimeType = attachment.mimeType.toLowerCase();
  const extension = fileExtensionOf(attachment.name);
  const isImage = attachment.kind === 'image' && Boolean(attachment.preview?.startsWith('data:image/'));
  const isPdf =
    Boolean(attachment.preview?.startsWith('data:application/pdf')) &&
    (mimeType === 'application/pdf' || extension === 'pdf');
  const textPreview = attachment.textPreview?.trim() ?? '';
  const KindIcon = isImage ? ImageIcon : FileText;
  return (
    <>
      <header className="attachment-preview__header">
        <span className="attachment-preview__icon" data-kind={isImage ? 'image' : 'document'}>
          <KindIcon size={18} aria-hidden="true" />
        </span>
        <div className="attachment-preview__heading">
          <Dialog.Title className="attachment-preview__title">{attachment.name}</Dialog.Title>
          <p className="attachment-preview__meta">
            {KIND_LABELS[attachment.kind] ?? '文件'} · {attachment.mimeType || '未知类型'} ·{' '}
            {formatAttachmentSize(attachment.size)}
          </p>
        </div>
        <Dialog.Close asChild>
          <button type="button" className="attachment-preview__close" aria-label="关闭预览">
            <X size={18} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </header>
      <div className="attachment-preview__body">
        {isImage && attachment.preview ? (
          <div className="attachment-preview__stage attachment-preview__stage--image">
            <img
              className="attachment-preview__image"
              src={attachment.preview}
              alt={attachment.name}
              data-testid="attachment-preview-image"
            />
          </div>
        ) : isPdf && attachment.preview ? (
          <div className="attachment-preview__stage attachment-preview__stage--pdf">
            <PdfPreview dataUrl={attachment.preview} name={attachment.name} />
          </div>
        ) : textPreview ? (
          <div className="attachment-preview__stage attachment-preview__stage--text">
            <pre className="attachment-preview__text" data-testid="attachment-preview-text">
              {textPreview}
            </pre>
          </div>
        ) : (
          <div className="attachment-preview__fallback" data-testid="attachment-preview-fallback">
            <span className="attachment-preview__fallback-icon" aria-hidden="true">
              <KindIcon size={26} />
            </span>
            <p className="attachment-preview__fallback-title">此文件暂不支持内容预览</p>
            <p className="attachment-preview__fallback-desc">
              图片、PDF、文本以及 Word / PowerPoint / Excel 文档会在此显示预览内容。
            </p>
          </div>
        )}
      </div>
      <footer className="attachment-preview__footer">
        <span>按 Esc 或点击空白处关闭预览</span>
      </footer>
    </>
  );
}

function PdfPreview({ dataUrl, name }: { dataUrl: string; name: string }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const blob = dataUrlToBlob(dataUrl);
    if (!blob) {
      setFailed(true);
      return;
    }
    const nextUrl = URL.createObjectURL(blob);
    setBlobUrl(nextUrl);
    setFailed(false);
    return () => {
      URL.revokeObjectURL(nextUrl);
    };
  }, [dataUrl]);
  if (failed) {
    return (
      <div className="attachment-preview__fallback" data-testid="attachment-preview-fallback">
        <span className="attachment-preview__fallback-icon" aria-hidden="true">
          <FileText size={26} />
        </span>
        <p className="attachment-preview__fallback-title">PDF 预览不可用</p>
        <p className="attachment-preview__fallback-desc">文件内容无法解析，可重新添加后重试。</p>
      </div>
    );
  }
  if (!blobUrl) return null;
  return (
    <iframe
      className="attachment-preview__pdf"
      src={blobUrl}
      title={`PDF 预览：${name}`}
      data-testid="attachment-preview-pdf"
    />
  );
}
