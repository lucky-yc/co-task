export type TrayMenuAction =
  | 'show-main'
  | 'toggle-widget'
  | 'toggle-fold'
  | 'toggle-click-through'
  | 'restore-click-through'
  | 'quick-capture'
  | 'new-task'
  | 'quit';

export interface TrayMenuState {
  widgetVisible: boolean;
  folded: boolean;
  clickThrough: boolean;
  runningAgents: boolean;
}

export interface TrayMenuItemModel {
  id: string;
  label: string;
  type?: 'separator';
  enabled?: boolean;
  action?: TrayMenuAction;
}

export function buildTrayMenuModel(state: TrayMenuState): TrayMenuItemModel[] {
  return [
    { id: 'show-main', label: '显示主窗口', action: 'show-main' },
    {
      id: 'toggle-widget',
      label: state.widgetVisible ? '隐藏待办窗' : '显示待办窗',
      action: 'toggle-widget'
    },
    {
      id: 'toggle-fold',
      label: state.folded ? '展开待办窗' : '折叠为胶囊',
      enabled: state.widgetVisible,
      action: 'toggle-fold'
    },
    {
      id: 'click-through',
      label: state.clickThrough ? '恢复鼠标交互' : '开启点击穿透',
      action: state.clickThrough ? 'restore-click-through' : 'toggle-click-through'
    },
    { id: 'separator-1', label: '', type: 'separator' },
    { id: 'quick-capture', label: '快速捕获', action: 'quick-capture' },
    { id: 'new-task', label: '新建任务', action: 'new-task' },
    { id: 'separator-2', label: '', type: 'separator' },
    { id: 'quit', label: '退出 CoTask', action: 'quit' }
  ];
}
