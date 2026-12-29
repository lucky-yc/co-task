import { useCallback, useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check } from 'lucide-react';
import type { WindowCloseAction } from '@cotask/core';
import { ModalContent } from './ModalContent';

export function WindowCloseDialog() {
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const openRef = useRef(false);
  const respondingRef = useRef(false);
  const minimizeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    const bridge = window.api?.windowClose;
    if (!bridge?.onRequest) {
      return;
    }
    return bridge.onRequest(() => {
      if (openRef.current) {
        return;
      }
      openRef.current = true;
      respondingRef.current = false;
      setRemember(false);
      setOpen(true);
    });
  }, []);

  const respond = useCallback((action: WindowCloseAction, rememberChoice: boolean) => {
    if (respondingRef.current) {
      return;
    }
    respondingRef.current = true;
    openRef.current = false;
    setOpen(false);
    setRemember(false);
    const bridge = window.api?.windowClose;
    if (!bridge?.respond) {
      return;
    }
    void bridge.respond({ action, remember: action !== 'cancel' && rememberChoice }).catch(() => undefined);
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        respond('cancel', false);
      }
    },
    [respond]
  );

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent
          className="close-dialog"
          data-testid="window-close-dialog"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            minimizeRef.current?.focus();
          }}
        >
          <Dialog.Title className="close-dialog__title">关闭 CoTask 窗口？</Dialog.Title>
          <Dialog.Description className="close-dialog__body">
            最小化到托盘后，智能体和后台任务会继续运行；退出应用会停止正在进行的工作。
          </Dialog.Description>

          <label className="close-dialog__remember">
            <input
              type="checkbox"
              className="close-dialog__checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              data-testid="window-close-remember"
            />
            <span className="close-dialog__box" aria-hidden="true">
              <Check size={12} />
            </span>
            <span>不再询问</span>
          </label>

          <div className="close-dialog__actions">
            <button
              type="button"
              className="close-dialog__btn close-dialog__btn--cancel"
              data-testid="window-close-cancel"
              onClick={() => respond('cancel', false)}
            >
              取消
            </button>
            <button
              type="button"
              className="close-dialog__btn close-dialog__btn--quit"
              data-testid="window-close-quit"
              onClick={() => respond('quit', remember)}
            >
              退出应用
            </button>
            <button
              ref={minimizeRef}
              type="button"
              className="close-dialog__btn close-dialog__btn--minimize"
              data-testid="window-close-minimize"
              onClick={() => respond('minimize-to-tray', remember)}
            >
              最小化到托盘
            </button>
          </div>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
