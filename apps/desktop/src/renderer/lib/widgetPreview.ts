/** Cross-component event used by the sidebar and overview to open the widget preview modal. */
export const WIDGET_PREVIEW_EVENT = 'cotast:open-widget-preview';

export function requestWidgetPreview(): void {
  window.dispatchEvent(new Event(WIDGET_PREVIEW_EVENT));
}
