import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, globalShortcut, session } from 'electron';
import { registerAppProtocol } from './protocol';
import { installSecurityPolicy } from './security';
import {
  WIDGET_FOLDED_HEIGHT,
  WIDGET_FOLDED_WIDTH,
  WIDGET_HEIGHT,
  WIDGET_WIDTH,
  clampAlpha,
  clampPositionToWorkArea,
  createWidgetWindow,
  loadWidgetState,
  type WidgetController
} from './windows/widget-window';

interface SmokeCheck {
  name: string;
  passed: boolean;
  detail: string;
}

const checks: SmokeCheck[] = [];
const screenshots: string[] = [];

function record(name: string, passed: boolean, detail: string): void {
  checks.push({ name, passed, detail });
}

function near(actual: number, expected: number, tolerance = 0.02): boolean {
  return Math.abs(actual - expected) <= tolerance;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function capture(controller: WidgetController, filePath: string): Promise<void> {
  const image = await controller.window.capturePage();
  writeFileSync(filePath, image.toPNG());
  screenshots.push(filePath);
}

let tracePath = '';

function trace(step: string): void {
  if (!tracePath) return;
  try {
    appendFileSync(tracePath, `${new Date().toISOString()} ${step}\n`, 'utf8');
  } catch {
    // tracing must never break the smoke test
  }
}

async function run(): Promise<void> {
  const evidenceDir = resolve(process.env['COTAST_EVIDENCE_DIR'] ?? join(process.cwd(), 'docs/evidence/m0'));
  mkdirSync(evidenceDir, { recursive: true });
  tracePath = join(evidenceDir, 'widget-smoke-trace.log');
  writeFileSync(tracePath, '', 'utf8');
  trace('run:start');

  const workDir = join(app.getPath('temp'), `cotast-widget-smoke-${process.pid}`);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  const statePath = process.env['COTAST_WIDGET_STATE_PATH'] ?? join(workDir, 'widget-state.json');

  const rendererDir = join(__dirname, '../renderer');
  const preloadPath = join(__dirname, '../preload/index.js');
  registerAppProtocol(rendererDir);
  installSecurityPolicy(session.defaultSession, { isDev: false });

  const controller = await createWidgetWindow({
    preloadPath,
    statePath,
    widgetUrl: 'cotast://app/widget.html'
  });
  const win = controller.window;
  trace('controller:created');
  await delay(400);
  trace('after:delay');

  const initialBounds = win.getBounds();
  record(
    'window-size-and-flags',
    initialBounds.width === WIDGET_WIDTH &&
      initialBounds.height === WIDGET_HEIGHT &&
      win.isAlwaysOnTop() &&
      win.isVisible() &&
      near(win.getOpacity(), 1.0),
    JSON.stringify({
      bounds: initialBounds,
      alwaysOnTop: win.isAlwaysOnTop(),
      visible: win.isVisible(),
      opacity: win.getOpacity()
    })
  );

  await capture(controller, join(evidenceDir, 'widget-expanded.png'));
  trace('captured:expanded');

  controller.setAlpha(5);
  record(
    'alpha-clamp-low',
    controller.getState().alpha === 20 && near(win.getOpacity(), 1.0),
    JSON.stringify({ stateAlpha: controller.getState().alpha, windowOpacity: win.getOpacity() })
  );

  controller.setAlpha(250);
  record(
    'alpha-clamp-high',
    controller.getState().alpha === 100 && near(win.getOpacity(), 1.0),
    JSON.stringify({ stateAlpha: controller.getState().alpha, windowOpacity: win.getOpacity() })
  );

  controller.setAlpha(60);
  record(
    'alpha-set-mid',
    controller.getState().alpha === 60 && near(win.getOpacity(), 1.0),
    JSON.stringify({ stateAlpha: controller.getState().alpha, windowOpacity: win.getOpacity() })
  );

  controller.setWindowOpacity(60);
  record(
    'window-opacity-set-mid',
    controller.getState().windowOpacity === 60 && near(win.getOpacity(), 0.6),
    JSON.stringify({ stateWindowOpacity: controller.getState().windowOpacity, windowOpacity: win.getOpacity() })
  );
  controller.setWindowOpacity(5);
  record(
    'window-opacity-clamp-low',
    controller.getState().windowOpacity === 20 && near(win.getOpacity(), 0.2),
    JSON.stringify({ stateWindowOpacity: controller.getState().windowOpacity, windowOpacity: win.getOpacity() })
  );
  controller.setWindowOpacity(100);
  record('clamp-alpha-pure', clampAlpha(Number.NaN) === 20 && clampAlpha(19.4) === 20 && clampAlpha(100.6) === 100, 'clampAlpha(0/19.4/100.6/NaN)');

  controller.setPrivacy(true);
  const privacyOn = controller.getState().privacy;
  controller.setPrivacy(false);
  record('privacy-toggle', privacyOn && controller.getState().privacy === false, JSON.stringify({ privacyOn }));

  controller.setFolded(true);
  await delay(250);
  const foldedBounds = win.getBounds();
  record(
    'fold-resize',
    foldedBounds.width === WIDGET_FOLDED_WIDTH &&
      foldedBounds.height === WIDGET_FOLDED_HEIGHT &&
      controller.getState().folded,
    JSON.stringify(foldedBounds)
  );
  await capture(controller, join(evidenceDir, 'widget-folded.png'));
  trace('captured:folded');

  controller.setFolded(false);
  await delay(250);
  const unfoldedBounds = win.getBounds();
  record(
    'unfold-resize',
    unfoldedBounds.width === WIDGET_WIDTH &&
      unfoldedBounds.height === WIDGET_HEIGHT &&
      !controller.getState().folded,
    JSON.stringify(unfoldedBounds)
  );

  trace('fold:unfolded');
  let bridgeExposed = false;
  const bridgeRoundtrip: {
    initialFolded: boolean | null;
    foldedAfterBridge: boolean;
    domFolded: string | null;
    restoredFolded: boolean;
  } = { initialFolded: null, foldedAfterBridge: false, domFolded: null, restoredFolded: false };
  try {
    bridgeExposed = Boolean(
      await win.webContents.executeJavaScript(
        "typeof window.api?.widget?.setFolded === 'function' && typeof window.api?.widget?.getState === 'function' && typeof window.api?.widget?.onState === 'function'"
      )
    );
    bridgeRoundtrip.initialFolded = (await win.webContents.executeJavaScript(
      'window.api.widget.getState().then((s) => s.folded)'
    )) as boolean;
    await win.webContents.executeJavaScript('window.api.widget.setFolded(true)');
    await delay(250);
    bridgeRoundtrip.foldedAfterBridge = controller.getState().folded;
    bridgeRoundtrip.domFolded = (await win.webContents.executeJavaScript(
      `document.querySelector('[data-testid="todo-widget"]')?.getAttribute('data-folded') ?? null`
    )) as string | null;
    await win.webContents.executeJavaScript('window.api.widget.setFolded(false)');
    await delay(250);
    bridgeRoundtrip.restoredFolded = controller.getState().folded;
  } catch (error) {
    record('widget-ipc-bridge-error', false, String(error));
  }
  record(
    'widget-bridge-exposed',
    bridgeExposed,
    'window.api.widget exposes getState/setFolded/onState through sandboxed preload'
  );
  record(
    'widget-ipc-roundtrip-and-state-sync',
    bridgeExposed &&
      bridgeRoundtrip.initialFolded === false &&
      bridgeRoundtrip.foldedAfterBridge === true &&
      bridgeRoundtrip.domFolded === 'true' &&
      bridgeRoundtrip.restoredFolded === false,
    JSON.stringify(bridgeRoundtrip)
  );
  trace('checked:ipc-bridge');
  let inlineBlocked = false;
  try {
    inlineBlocked = (await win.webContents.executeJavaScript(
      `(async () => {
        const el = document.createElement('script');
        el.textContent = 'window.__cotastInlineExecuted = true;';
        document.body.appendChild(el);
        await new Promise((r) => setTimeout(r, 50));
        return window.__cotastInlineExecuted === undefined;
      })()`
    )) as boolean;
  } catch (error) {
    record('csp-inline-script-blocked', false, String(error));
  }
  record('csp-inline-script-blocked', inlineBlocked, 'inline <script> must not execute under script-src self');
  trace('checked:csp');

  trace('before:clickthrough');
  controller.setClickThrough(true);
  await delay(100);
  const activeAccelerator = controller.getRestoreAccelerator();
  const shortcutWhileClickThrough = activeAccelerator
    ? globalShortcut.isRegistered(activeAccelerator)
    : false;
  const clickThroughState = controller.getState().clickThrough;
  const shortcutFlag = controller.isRestoreShortcutRegistered();

  controller.restoreFromClickThrough();
  await delay(200);
  const shortcutAfterRestore = activeAccelerator
    ? globalShortcut.isRegistered(activeAccelerator)
    : false;
  record(
    'click-through-and-shortcut-restore',
    clickThroughState === true &&
      shortcutFlag === true &&
      shortcutWhileClickThrough === true &&
      controller.getState().clickThrough === false &&
      !shortcutAfterRestore,
    JSON.stringify({
      activeAccelerator,
      clickThroughState,
      shortcutFlag,
      shortcutWhileClickThrough,
      afterRestoreClickThrough: controller.getState().clickThrough,
      shortcutAfterRestore
    })
  );

  trace('checked:clickthrough');
  controller.setAlpha(90);
  const savedBefore = win.getBounds();
  controller.persistState();
  const persistedRaw = existsSync(statePath) ? readFileSync(statePath, 'utf8') : '';
  let persisted: { x?: number; y?: number; alpha?: number } = {};
  try {
    persisted = JSON.parse(persistedRaw) as typeof persisted;
  } catch {
    persisted = {};
  }
  trace('persisted');
  controller.destroy();
  trace('destroyed');
  await delay(150);

  const reloaded = loadWidgetState(statePath);
  const controller2 = await createWidgetWindow({
    preloadPath,
    statePath,
    widgetUrl: 'cotast://app/widget.html'
  });
  await delay(300);
  trace('controller2:created');
  const restoredBounds = controller2.window.getBounds();
  record(
    'position-memory-persist-reload',
    persisted.x === savedBefore.x &&
      persisted.y === savedBefore.y &&
      restoredBounds.x === savedBefore.x &&
      restoredBounds.y === savedBefore.y &&
      reloaded.alpha === 90,
    JSON.stringify({ savedBefore, persisted, restoredBounds })
  );
  controller2.destroy();
  trace('controller2:destroyed');

  const clamped = clampPositionToWorkArea(-5000, 99999, WIDGET_WIDTH, WIDGET_HEIGHT, [
    { x: 0, y: 0, width: 1920, height: 1040 }
  ]);
  record(
    'position-clamp-offscreen',
    clamped.x === 0 && clamped.y === 1040 - WIDGET_HEIGHT,
    JSON.stringify(clamped)
  );


  const failed = checks.filter((check) => !check.passed).map((check) => check.name);
  const result = {
    name: 'transparent-widget',
    platform: process.platform,
    electron: process.versions['electron'],
    timestamp: new Date().toISOString(),
    passed: failed.length === 0,
    checks,
    failed,
    screenshots,
    unverified: [
      'global hotkey physical keypress (registration and restore handler verified programmatically)',
      'macOS 13+ widget behavior',
      'GPU fallback on unusual display adapters'
    ]
  };
  writeFileSync(join(evidenceDir, 'widget-smoke.json'), JSON.stringify(result, null, 2), 'utf8');
  trace('result:written');
  console.log(`WIDGET_SMOKE_RESULT ${JSON.stringify(result)}`);
  app.exit(result.passed ? 0 : 1);
}

app.on('window-all-closed', () => {
  // Keep the smoke process alive across widget destroy/recreate checks.
});

app
  .whenReady()
  .then(run)
  .catch((error: unknown) => {
    const evidenceDir = resolve(process.env['COTAST_EVIDENCE_DIR'] ?? join(process.cwd(), 'docs/evidence/m0'));
    try {
      mkdirSync(evidenceDir, { recursive: true });
      writeFileSync(
        join(evidenceDir, 'widget-smoke-error.log'),
        `${new Date().toISOString()}\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
        'utf8'
      );
    } catch {
      // ignore evidence write failure in fatal handler
    }
    app.exit(1);
  });
