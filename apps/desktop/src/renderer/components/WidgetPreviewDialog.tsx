import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from './ModalContent';
import { X } from 'lucide-react';
import { Button, cn } from '@cotask/ui';
import { usePrototypeStore } from '../store';
import { TodoWidget } from '../widget/TodoWidget';

const OPACITY_DEFAULT_PERCENT = 88;

export function WidgetPreviewPanel({ onClose }: { onClose?: () => void } = {}) {
  const todos = usePrototypeStore((state) => state.todos);
  const toggleTodo = usePrototypeStore((state) => state.toggleTodo);
  const addTodo = usePrototypeStore((state) => state.addTodo);
  const agents = usePrototypeStore((state) => state.agents);

  const [folded, setFolded] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [clickThrough, setClickThrough] = useState(false);
  const [opacity, setOpacity] = useState(OPACITY_DEFAULT_PERCENT / 100);
  const [windowOpacity, setWindowOpacity] = useState(1);
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);

  const agentLabel = (agentId: string) => agents.find((agent) => agent.id === agentId)?.name;

  return (
    <>
      <div className="widget-preview-stage">
        <div
          className={cn('widget-frame', folded && 'widget-frame--folded')}
          data-testid="widget-preview-frame"
          data-folded={folded ? 'true' : 'false'}
          style={{ width: folded ? 180 : 340, height: folded ? 48 : 460 }}
        >
          <TodoWidget
            items={todos}
            folded={folded}
            privacy={privacy}
            clickThrough={clickThrough}
            opacity={opacity}
            windowOpacity={windowOpacity}
            alwaysOnTop={alwaysOnTop}
            showCompleted={showCompleted}
            embedded
            agentLabel={agentLabel}
            onToggle={toggleTodo}
            onAdd={addTodo}
            onFoldChange={setFolded}
            onPrivacyChange={setPrivacy}
            onClickThroughChange={setClickThrough}
            onOpacityChange={setOpacity}
            onWindowOpacityChange={setWindowOpacity}
            onAlwaysOnTopChange={setAlwaysOnTop}
            onShowCompletedChange={setShowCompleted}
            onClose={onClose}
          />
        </div>
        <div className="widget-frame__caption">
          {folded ? '折叠胶囊视图 · 约 180×48' : '展开视图 · 340×460'} · 背景不透明度{' '}
          {Math.round(opacity * 100)}% · 整窗不透明度 {Math.round(windowOpacity * 100)}%
        </div>
      </div>

      <div className="widget-preview-side">
        <div className="card">
          <div className="card__title">预览状态</div>
          <div className="widget-preview-toggles">
            <button
              type="button"
              className={cn('toggle-chip', folded && 'is-on')}
              aria-pressed={folded}
              onClick={() => setFolded((prev) => !prev)}
            >
              折叠为胶囊
            </button>
            <button
              type="button"
              className={cn('toggle-chip', privacy && 'is-on')}
              aria-pressed={privacy}
              onClick={() => setPrivacy((prev) => !prev)}
            >
              隐私模式
            </button>
            <button
              type="button"
              className={cn('toggle-chip', clickThrough && 'is-on')}
              aria-pressed={clickThrough}
              onClick={() => setClickThrough((prev) => !prev)}
            >
              点击穿透
            </button>
            <button
              type="button"
              className={cn('toggle-chip', showCompleted && 'is-on')}
              aria-pressed={showCompleted}
              onClick={() => setShowCompleted((prev) => !prev)}
            >
              显示已完成
            </button>
            <button
              type="button"
              className={cn('toggle-chip', alwaysOnTop && 'is-on')}
              aria-pressed={alwaysOnTop}
              onClick={() => setAlwaysOnTop((prev) => !prev)}
            >
              窗口置顶
            </button>
          </div>
          <label className="field widget-preview-slider">
            <span className="field__label">背景不透明度（20%–100%）</span>
            <input
              className="slider"
              type="range"
              min={20}
              max={100}
              step={1}
              value={Math.round(opacity * 100)}
              aria-label="预览背景不透明度"
              onChange={(event) => setOpacity(Number(event.target.value) / 100)}
            />
          </label>
          <label className="field widget-preview-slider">
            <span className="field__label">整窗不透明度（20%–100%）</span>
            <input
              className="slider"
              type="range"
              min={20}
              max={100}
              step={1}
              value={Math.round(windowOpacity * 100)}
              aria-label="预览整窗不透明度"
              onChange={(event) => setWindowOpacity(Number(event.target.value) / 100)}
            />
          </label>
          <p className="hint">独立窗口里这些开关位于右上角「⋯」菜单；此处提供同样能力便于快速演示。</p>
        </div>

        <div className="card">
          <div className="card__title">窗口规格</div>
          <ul className="spec-list">
            <li>独立渲染入口 <code>widget.html</code>，透明背景样式只在该入口加载，不会泄漏到主窗口。</li>
            <li>展开 340×460；折叠胶囊 180×48（主进程控制窗口尺寸），胶囊可拖动移动。</li>
            <li>未完成 + 今天/已逾期优先，最多 8 条，超出显示「还有 N 项」；勾选可完成并撤销。</li>
            <li>点击穿透开启后显示恢复提示，全局快捷键 Ctrl/Cmd+Alt+P（备选 Alt+Shift+P）恢复鼠标交互。</li>
            <li>窗口置顶、多屏位置记忆、托盘隐藏由主进程负责；本页仅演示渲染层状态。</li>
          </ul>
        </div>
      </div>
    </>
  );
}

export function WidgetPreviewDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent className="ui-modal ui-modal--wide widget-preview-modal" data-testid="widget-preview-dialog">
          <div className="ui-modal__header">
            <div>
              <div className="ui-modal__eyebrow">桌面待办窗 · 独立透明窗口</div>
              <Dialog.Title className="ui-modal__title">待办窗预览</Dialog.Title>
              <Dialog.Description className="ui-modal__desc">
                与 widget.html 共用同一个渲染组件；这里用于在原型中联调折叠胶囊、隐私模式、点击穿透与背景不透明度。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="ui-modal__body widget-preview-body">
            <WidgetPreviewPanel onClose={() => onOpenChange(false)} />
          </div>

          <div className="ui-modal__footer">
            <span className="hint">待办数据与主窗口共享（原型内为同一 store）；独立窗口实际通过本地存储/IPC 同步。</span>
            <Dialog.Close asChild>
              <Button variant="secondary">关闭</Button>
            </Dialog.Close>
          </div>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
