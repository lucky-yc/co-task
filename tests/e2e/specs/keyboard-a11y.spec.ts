import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

interface FocusNode {
  tagName: string;
  id: string;
  textContent: string | null;
  labels?: ArrayLike<{ textContent: string | null }>;
  getAttribute(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  closest(selector: string): unknown;
  parentElement: FocusNode | null;
  getBoundingClientRect(): { width: number; height: number };
}

interface FocusSurface {
  document: {
    activeElement: FocusNode | null;
  };
  getComputedStyle(element: unknown): { outlineStyle: string; outlineWidth: string };
}

interface ActiveElementSnapshot {
  tag: string;
  id: string;
  label: string;
  testId: string | null;
  initialFocus: boolean;
  insideMain: boolean;
  insideDialog: boolean;
  visible: boolean;
  outlineStyle: string;
  outlineWidth: string;
}

interface RendererSurface {
  location: { hash: string };
}

async function waitForWidgetPage(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const widget = app.windows().find((candidate) => candidate.url().includes('widget.html'));
    if (widget) {
      await widget.waitForLoadState('domcontentloaded');
      await expect(widget.getByTestId('todo-widget')).toBeVisible();
      return widget;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('待办窗未在预期时间内打开');
}

async function activeElementSnapshot(page: Page): Promise<ActiveElementSnapshot | null> {
  return page.evaluate(() => {
    const surface = globalThis as unknown as FocusSurface;
    const active = surface.document.activeElement;
    if (!active) return null;
    const rect = active.getBoundingClientRect();
    const style = surface.getComputedStyle(active);
    let outlineStyle = style.outlineStyle;
    let outlineWidth = style.outlineWidth;
    let container: FocusNode | null = active;
    while (outlineStyle === 'none' && container.parentElement) {
      container = container.parentElement;
      const containerStyle = surface.getComputedStyle(container);
      if (containerStyle.outlineStyle !== 'none' && parseFloat(containerStyle.outlineWidth) > 0) {
        outlineStyle = containerStyle.outlineStyle;
        outlineWidth = containerStyle.outlineWidth;
        break;
      }
    }
    const labelFromControls = active.labels
      ? Array.from(active.labels)
          .map((label) => label.textContent ?? '')
          .join(' ')
      : '';
    const rawLabel =
      [
        active.getAttribute('aria-label'),
        active.getAttribute('placeholder'),
        active.getAttribute('title'),
        active.textContent,
        labelFromControls
      ].find((part): part is string => typeof part === 'string' && part.trim().length > 0) ?? '';
    return {
      tag: active.tagName.toLowerCase(),
      id: active.id,
      label: rawLabel.replace(/\s+/g, ' ').trim().slice(0, 100),
      testId: active.getAttribute('data-testid'),
      initialFocus: active.getAttribute('data-a11y-initial-focus') !== null,
      insideMain: Boolean(active.closest('#main-content')),
      insideDialog: Boolean(active.closest('[role="dialog"]')),
      visible: rect.width > 0 && rect.height > 0,
      outlineStyle,
      outlineWidth
    };
  });
}

async function expectFocusedWithVisibleOutline(
  page: Page,
  expectation: { insideMain?: boolean; insideDialog?: boolean } = {}
): Promise<ActiveElementSnapshot> {
  const snapshot = await activeElementSnapshot(page);
  expect(snapshot, '应有元素获得焦点').not.toBeNull();
  const active = snapshot!;
  expect(active.visible, `焦点元素应可见：${JSON.stringify(active)}`).toBe(true);
  expect(active.outlineStyle, `焦点元素应有可见轮廓：${JSON.stringify(active)}`).not.toBe('none');
  expect(parseFloat(active.outlineWidth), `焦点轮廓宽度应大于 0：${JSON.stringify(active)}`).toBeGreaterThan(0);
  if (expectation.insideMain !== undefined) {
    expect(active.insideMain, `焦点应位于主内容区：${JSON.stringify(active)}`).toBe(expectation.insideMain);
  }
  if (expectation.insideDialog !== undefined) {
    expect(active.insideDialog, `焦点应位于弹窗内：${JSON.stringify(active)}`).toBe(expectation.insideDialog);
  }
  return active;
}

async function currentHash(page: Page): Promise<string> {
  return page.evaluate(() => (globalThis as unknown as RendererSurface).location.hash);
}

async function markInitialFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = (globalThis as unknown as FocusSurface).document.activeElement;
    active?.setAttribute?.('data-a11y-initial-focus', 'true');
  });
}

async function traverseMainWithKeyboard(page: Page, context: string): Promise<number> {
  let stops = 0;
  for (let step = 0; step < 100; step += 1) {
    await page.keyboard.press('Tab');
    const active = await expectFocusedWithVisibleOutline(page);
    if (!active.insideMain) {
      expect(stops, `${context}：主内容区应至少有一个可聚焦控件`).toBeGreaterThan(0);
      return stops;
    }
    expect(active.label.length, `${context}第 ${stops + 1} 个焦点应有可读名称：${JSON.stringify(active)}`).toBeGreaterThan(0);
    stops += 1;
  }
  throw new Error(`${context}：Tab 遍历超过 100 步未离开主内容区`);
}

test.describe('键盘可达性与焦点管理', () => {
  let app: ElectronApplication | undefined;
  let dataDir = '';
  const pageErrors: string[] = [];

  test.afterEach(async () => {
    await app?.close().catch(() => {});
    app = undefined;
    if (dataDir) {
      cleanupDataDir(dataDir);
      dataDir = '';
    }
    pageErrors.length = 0;
  });

  test('引导向导可用键盘完成外观、步骤切换与首任务创建', async () => {
    test.setTimeout(120_000);
    dataDir = createIsolatedDataDir('cotask-e2e-a11y-onboarding');
    const launched = await launchElectron(dataDir, {}, { completeOnboarding: false });
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const wizard = page.getByTestId('onboarding-wizard');
    await expect(wizard).toBeVisible();
    await expect(wizard.getByRole('heading', { name: '选择外观' })).toBeVisible();

    const themeGroup = wizard.getByRole('radiogroup', { name: '主题模式' });
    await themeGroup.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('onboarding-theme-mode-light')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('onboarding-theme-mode-dark')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('onboarding-theme-mode-dark')).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const accentGroup = wizard.getByRole('radiogroup', { name: '配色' });
    await accentGroup.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('onboarding-accent-jade')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'jade');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('onboarding-accent-amber')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('onboarding-accent-amber')).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'amber');

    await page.getByTestId('onboarding-next').focus();
    await expectFocusedWithVisibleOutline(page, { insideDialog: true });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('onboarding-step-1')).toBeVisible();
    await page.getByTestId('onboarding-next').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('onboarding-step-2')).toBeVisible();
    await page.getByTestId('onboarding-next').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('onboarding-step-3')).toBeVisible();
    await page.getByTestId('onboarding-next').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('onboarding-step-4')).toBeVisible();
    const firstTaskInput = page.getByTestId('onboarding-first-task');
    await expect(firstTaskInput).toBeFocused();

    await page.keyboard.type('键盘创建的第一项任务');
    const finishButton = page.getByTestId('onboarding-finish-create');
    await expect(finishButton).toBeEnabled();
    await finishButton.focus();
    await page.keyboard.press('Enter');
    await expect(wizard).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: '桌面待办' })).toContainText('键盘创建的第一项任务');
    expect(pageErrors).toEqual([]);
  });

  test('跳过链接、主导航与核心页面可键盘遍历且焦点可见', async () => {
    test.setTimeout(120_000);
    dataDir = createIsolatedDataDir('cotask-e2e-a11y-main');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(page.locator('.skip-link')).toBeFocused();
    await expectFocusedWithVisibleOutline(page);
    await page.keyboard.press('Tab');
    const firstNavLink = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '总览', exact: true });
    await expect(firstNavLink).toBeFocused();
    await expectFocusedWithVisibleOutline(page);
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('.skip-link')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();

    await traverseMainWithKeyboard(page, '总览');

    const pages: Array<{ path: string; label: string; heading: string }> = [
      { path: '/tasks', label: '任务', heading: '任务' },
      { path: '/inbox', label: '收件箱', heading: '收件箱' },
      { path: '/agents', label: '智能体', heading: '智能体' },
      { path: '/overview', label: '总览', heading: '总览' }
    ];
    for (const entry of pages) {
      const link = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: entry.label, exact: true });
      await link.focus();
      await page.keyboard.press('Enter');
      await expect.poll(async () => currentHash(page)).toBe(`#${entry.path}`);
      await expect(page.getByRole('heading', { level: 1, name: entry.heading, exact: true })).toBeVisible();
      await expect(page.locator('#main-content')).toBeFocused();
      await traverseMainWithKeyboard(page, entry.label);
    }

    // 会话入口移至侧栏「最近任务」的 ＋ 按钮；键盘可进入统一新会话页并遍历
    const newSessionButton = page
      .locator('.sb-recent__head')
      .getByRole('button', { name: '新建会话', exact: true });
    await newSessionButton.focus();
    await expectFocusedWithVisibleOutline(page);
    await page.keyboard.press('Enter');
    await expect.poll(async () => currentHash(page)).toBe('#/sessions?new=1');
    await expect(page.getByTestId('new-session-view')).toBeVisible();
    await expect(page.locator('#main-content')).toBeFocused();
    await traverseMainWithKeyboard(page, '会话');

    const overviewLink = page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '总览', exact: true });
    await overviewLink.focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => currentHash(page)).toBe('#/overview');
    await expect(page.locator('#main-content')).toBeFocused();

    // 设置页为独立两栏工作区：主导航让位于设置侧栏，「返回」按钮把焦点交还给原页面
    const settingsLink = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true });
    await settingsLink.focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => currentHash(page)).toBe('#/settings');
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await expect(page.locator('#main-content')).toBeFocused();
    await traverseMainWithKeyboard(page, '设置');
    const backButton = page.getByTestId('settings-back');
    await backButton.focus();
    await expectFocusedWithVisibleOutline(page);
    await page.keyboard.press('Enter');
    await expect.poll(async () => currentHash(page)).toBe('#/overview');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.locator('#main-content')).toBeFocused();
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('设置页单选组、任务弹窗与待办窗预览支持键盘操作并正确归还焦点', async () => {
    test.setTimeout(120_000);
    dataDir = createIsolatedDataDir('cotask-e2e-a11y-dialogs');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    const settingsLink = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true });
    await settingsLink.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();

    const themeGroup = page.getByRole('radiogroup', { name: '主题模式' });
    await themeGroup.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('theme-option-light')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('theme-option-dark')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('theme-option-dark')).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const accentGroup = page.getByRole('radiogroup', { name: '配色' });
    await accentGroup.locator('[role="radio"][aria-checked="true"]').focus();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('accent-option-jade')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'jade');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('accent-option-amber')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('accent-option-amber')).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'amber');
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const api = (
            globalThis as unknown as {
              api: { appearance: { get(): Promise<{ mode: string; accent: string }> } };
            }
          ).api;
          const state = await api.appearance.get();
          return `${state.mode}:${state.accent}`;
        })
      )
      .toBe('dark:amber');

    // 设置页隐藏主导航，先用键盘「返回」回到总览，再进入任务页
    const backButton = page.getByTestId('settings-back');
    await backButton.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    const tasksLink = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true });
    await tasksLink.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();

    const viewGroup = page.getByRole('group', { name: '任务视图' });
    await viewGroup.locator('.ui-seg__item[aria-pressed="true"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(viewGroup.locator('.ui-seg__item[aria-pressed="true"]')).toContainText('列表');
    await expect(viewGroup.locator('.ui-seg__item[aria-pressed="true"]')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(viewGroup.locator('.ui-seg__item[aria-pressed="true"]')).toContainText('看板');

    const createTrigger = page.getByRole('button', { name: '新建任务', exact: true });
    await createTrigger.focus();
    await page.keyboard.press('Enter');
    const createDialog = page.getByTestId('create-task-dialog');
    await expect(createDialog).toBeVisible();
    await expect(createDialog.getByLabel('任务标题')).toBeFocused();
    await expectFocusedWithVisibleOutline(page, { insideDialog: true });
    await page.keyboard.press('Escape');
    await expect(createDialog).toBeHidden();
    await expect(createTrigger).toBeFocused();
    await expectFocusedWithVisibleOutline(page);

    const settingsLinkForWidget = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true });
    await settingsLinkForWidget.click();
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    const previewTrigger = page.getByTestId('settings-nav-widget');
    await previewTrigger.focus();
    await page.keyboard.press('Enter');
    const previewDialog = page.getByTestId('widget-preview-dialog');
    await expect(previewDialog).toBeVisible();
    await expectFocusedWithVisibleOutline(page, { insideDialog: true });
    await markInitialFocus(page);
    let previewStops = 0;
    let previewWrapped = false;
    for (let step = 0; step < 20; step += 1) {
      await page.keyboard.press('Tab');
      const focused = await expectFocusedWithVisibleOutline(page, { insideDialog: true });
      if (focused.initialFocus) {
        previewWrapped = true;
        break;
      }
      previewStops += 1;
    }
    expect(previewStops, '待办窗预览弹窗内应有可聚焦控件').toBeGreaterThan(0);
    expect(previewWrapped, 'Tab 焦点应在弹窗内回绕而不逃逸').toBe(true);
    await page.keyboard.press('Escape');
    await expect(previewDialog).toBeHidden();
    await expect(previewTrigger).toBeFocused();
    await expectFocusedWithVisibleOutline(page);
    expect(pageErrors).toEqual([]);
  });

  test('待办窗菜单、快速添加与完成撤销可完全用键盘操作', async () => {
    test.setTimeout(120_000);
    dataDir = createIsolatedDataDir('cotask-e2e-a11y-widget');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const main = launched.page;
    main.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    const widget = await waitForWidgetPage(launched.app);
    widget.on('pageerror', (error) => pageErrors.push(error.message));

    await widget.keyboard.press('Tab');
    await expect(widget.getByRole('button', { name: '更多选项', exact: true })).toBeFocused();
    await widget.keyboard.press('Enter');
    const menu = widget.locator('#widget-options-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('switch', { name: '隐私模式', exact: true })).toBeFocused();
    await widget.keyboard.press('ArrowDown');
    const afterArrow = await activeElementSnapshot(widget);
    expect(afterArrow?.label).toBe('点击穿透');
    await widget.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(widget.getByRole('button', { name: '更多选项', exact: true })).toBeFocused();

    let reachedAddInput = false;
    for (let step = 0; step < 10; step += 1) {
      await widget.keyboard.press('Tab');
      const focused = await expectFocusedWithVisibleOutline(widget);
      if (focused.tag === 'input' && focused.label === '添加待办') {
        reachedAddInput = true;
        break;
      }
    }
    expect(reachedAddInput, '应能通过 Tab 到达快速添加输入框').toBe(true);
    await expect(widget.getByLabel('添加待办')).toBeFocused();
    await widget.keyboard.type('键盘添加待办');
    await widget.keyboard.press('Enter');
    const widgetTitle = widget.locator('.widget-item__title').filter({ hasText: '键盘添加待办' });
    await expect(widgetTitle).toBeVisible();

    await widget.keyboard.press('Tab');
    const checkbox = widget.getByRole('checkbox', { name: '完成：键盘添加待办', exact: true });
    await expect(checkbox).toBeFocused();
    await widget.keyboard.press('Space');
    await expect(widgetTitle).toHaveCount(0);
    const undoButton = widget.getByRole('button', { name: '撤销', exact: true });
    await expect(undoButton).toBeVisible();
    await undoButton.focus();
    await widget.keyboard.press('Enter');
    await expect(widgetTitle).toBeVisible();

    await expect(main.locator('[data-testid="metric-todo"] .metric-card__value')).toHaveText('1');
    expect(pageErrors).toEqual([]);
  });
});
