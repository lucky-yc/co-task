import { forwardRef, useState, type ComponentPropsWithoutRef, type ElementRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';

type ModalContentProps = ComponentPropsWithoutRef<typeof Dialog.Content>;

/**
 * Radix Dialog 默认只在存在 Dialog.Trigger 时归还焦点；本应用的弹窗由外部状态打开，
 * 因此在提交前记录当前焦点元素，关闭时归还，避免键盘用户焦点落回 body。
 */
export const ModalContent = forwardRef<ElementRef<typeof Dialog.Content>, ModalContentProps>(
  function ModalContent({ onCloseAutoFocus, ...props }, ref) {
    const [returnFocusTarget] = useState<HTMLElement | null>(() => {
      const active = typeof document === 'undefined' ? null : document.activeElement;
      return active instanceof HTMLElement && active !== document.body ? active : null;
    });

    return (
      <Dialog.Content
        {...props}
        ref={ref}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) {
            return;
          }
          event.preventDefault();
          if (returnFocusTarget?.isConnected) {
            returnFocusTarget.focus();
            if (document.activeElement === returnFocusTarget) {
              return;
            }
          }
          const fallback = document.getElementById('main-content');
          if (fallback instanceof HTMLElement) {
            fallback.focus();
          }
        }}
      />
    );
  }
);
