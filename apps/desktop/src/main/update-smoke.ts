import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';

export async function runUpdateSmoke(feedUrl: string): Promise<void> {
  const outDir = process.env['COTAST_UPDATE_SMOKE_OUT'];
  if (!outDir) return;
  const events: Array<{ type: string; at: string; detail?: unknown }> = [];
  const log = (type: string, detail?: unknown): void => {
    const entry = { type, at: new Date().toISOString(), ...(detail !== undefined ? { detail } : {}) };
    events.push(entry);
    try {
      appendFileSync(join(outDir, 'update-events.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {
      // event log is diagnostic only
    }
  };
  const finish = (result: Record<string, unknown>): void => {
    try {
      writeFileSync(
        join(outDir, 'update-smoke.json'),
        JSON.stringify({ appVersion: app.getVersion(), feedUrl, events, ...result }, null, 2),
        'utf8'
      );
    } catch {
      // ignore evidence write failures
    }
    if (process.env['COTAST_UPDATE_SMOKE_EXIT'] === '1') {
      app.exit(0);
    }
  };

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl });

  autoUpdater.on('checking-for-update', () => log('checking-for-update'));
  autoUpdater.on('update-available', (info) =>
    log('update-available', { version: info.version, files: info.files?.map((file) => file.url) })
  );
  autoUpdater.on('update-not-available', (info) => {
    log('update-not-available', { version: info.version });
    finish({ status: 'up-to-date' });
  });
  autoUpdater.on('download-progress', (progress) =>
    log('download-progress', {
      percent: Math.round(progress.percent),
      transferred: progress.transferred,
      total: progress.total
    })
  );
  autoUpdater.on('update-downloaded', (info) => {
    const downloadedFile = (info as { downloadedFile?: string }).downloadedFile ?? null;
    log('update-downloaded', { version: info.version, downloadedFile });
    const install = process.env['COTAST_UPDATE_SMOKE_INSTALL'] === '1';
    finish({ status: 'downloaded', newVersion: info.version, downloadedFile, installRequested: install });
    if (install) {
      setTimeout(() => {
        autoUpdater.quitAndInstall(true, true);
      }, 300);
    }
  });
  autoUpdater.on('error', (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    log('error', { message });
    finish({ status: 'error', error: message });
  });

  try {
    await autoUpdater.checkForUpdates();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    log('check-error', { message });
    finish({ status: 'error', error: message });
  }
}
