#!/usr/bin/env node
/**
 * Zero-dependency WCAG contrast audit for CoTask design tokens.
 *
 * Parses packages/ui/src/tokens.css theme blocks (light/dark + accent palettes)
 * and verifies the documented foreground/background pairs actually used by UI
 * components. Text pairs target WCAG 2.x AA (4.5:1); non-text control borders
 * and focus indicators target WCAG 1.4.11 (3:1).
 *
 * Usage:
 *   node scripts/check-contrast.mjs [--verbose]
 *
 * Exits 1 on any regression, missing token, or unsupported color value.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TOKENS_PATH = fileURLToPath(new URL('../packages/ui/src/tokens.css', import.meta.url));
const ACCENTS = ['jade', 'amber', 'ink', 'crimson', 'violet'];
const verbose = process.argv.includes('--verbose');

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseDeclarations(body) {
  const declarations = {};
  const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
  let match;
  while ((match = re.exec(body)) !== null) {
    declarations[match[1]] = match[2].trim();
  }
  return declarations;
}

function parseTokens(css) {
  const light = { base: {}, palettes: {} };
  const dark = { base: {}, palettes: {} };
  const shared = {};
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = blockRe.exec(stripComments(css))) !== null) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    const declarations = parseDeclarations(match[2]);
    const accentMatch = /^\[data-theme='(light|dark)'\]\[data-accent='([a-z]+)'\]$/.exec(selector);
    if (accentMatch) {
      const [, theme, accent] = accentMatch;
      if (!ACCENTS.includes(accent)) {
        throw new Error(`Unknown accent palette in selector: ${selector}`);
      }
      const target = theme === 'light' ? light : dark;
      target.palettes[accent] = { ...(target.palettes[accent] ?? {}), ...declarations };
      continue;
    }
    if (selector.includes('[data-accent-preview=')) {
      continue;
    }
    if (selector.includes('[data-theme=\'light\']')) {
      Object.assign(light.base, declarations);
    } else if (selector.includes('[data-theme=\'dark\']')) {
      Object.assign(dark.base, declarations);
    } else if (selector === ':root') {
      Object.assign(shared, declarations);
    }
  }
  for (const [themeName, theme] of [['light', light], ['dark', dark]]) {
    if (Object.keys(theme.base).length === 0) {
      throw new Error(`Missing ${themeName} theme block in tokens.css`);
    }
    for (const accent of ACCENTS) {
      if (!theme.palettes[accent]) {
        throw new Error(`Missing ${themeName} accent palette: ${accent}`);
      }
    }
  }
  return { shared, light, dark };
}

function buildCombos(tokens) {
  const combos = [];
  for (const themeName of ['light', 'dark']) {
    const theme = tokens[themeName];
    combos.push({
      name: `${themeName}:default`,
      tokens: { ...tokens.shared, ...theme.base }
    });
    for (const accent of ACCENTS) {
      combos.push({
        name: `${themeName}:${accent}`,
        tokens: { ...tokens.shared, ...theme.base, ...theme.palettes[accent] }
      });
    }
  }
  return combos;
}

function parseHex(value, label) {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value);
  if (!match) {
    throw new Error(`Unsupported color value for ${label}: ${value}`);
  }
  let hex = match[1];
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((char) => char + char)
      .join('');
  }
  return [0, 2, 4].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
}

function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const fg = relativeLuminance(parseHex(fgHex, 'foreground'));
  const bg = relativeLuminance(parseHex(bgHex, 'background'));
  const lighter = Math.max(fg, bg);
  const darker = Math.min(fg, bg);
  return (lighter + 0.05) / (darker + 0.05);
}

function buildChecks() {
  const text = [];
  const nonText = [];
  const waived = [];
  const add = (list, fg, bg, min, extra = {}) => {
    list.push({ fg, bg, min, ...extra });
  };

  const bgSurfaces = ['--bg-canvas', '--bg-surface', '--bg-subtle', '--bg-hover', '--bg-inset', '--bg-sidebar'];

  for (const fg of ['--text-primary', '--text-secondary', '--text-tertiary']) {
    for (const bg of bgSurfaces) add(text, fg, bg, 4.5);
  }

  for (const status of ['amber', 'blue', 'green', 'red', 'neutral']) {
    for (const bg of ['--bg-surface', '--bg-canvas', `--status-${status}-soft`]) {
      add(text, `--status-${status}`, bg, 4.5);
    }
    add(text, `--status-${status}-ink`, `--status-${status}-soft`, 4.5);
    add(text, `--status-${status}-ink`, '--bg-surface', 4.5);
  }

  for (const tone of ['jade', 'ochre', 'slate', 'plum', 'teal', 'rose']) {
    add(text, `--tone-${tone}-fg`, `--tone-${tone}-bg`, 4.5);
  }

  for (const bg of [
    '--bg-canvas',
    '--bg-surface',
    '--bg-subtle',
    '--bg-hover',
    '--bg-inset',
    '--bg-sidebar',
    '--accent-soft'
  ]) {
    // Text on accent-soft-hover uses --accent-ink (.ui-btn--soft / .task-chip), checked below.
    add(text, '--accent', bg, 4.5);
  }
  for (const bg of ['--accent-soft', '--accent-soft-hover', '--bg-surface']) {
    add(text, '--accent-ink', bg, 4.5);
  }
  for (const bg of ['--accent', '--accent-hover', '--accent-press']) {
    add(text, '--accent-contrast', bg, 4.5);
  }
  for (const bg of ['--status-red', '--status-amber']) {
    add(text, '--text-inverse', bg, 4.5);
  }

  for (const fg of ['--control-border', '--control-border-strong']) {
    for (const bg of ['--bg-canvas', '--bg-surface', '--bg-subtle', '--bg-inset', '--bg-sidebar']) {
      add(nonText, fg, bg, 3);
    }
  }
  for (const bg of ['--bg-canvas', '--bg-surface', '--bg-subtle', '--accent-soft']) {
    add(nonText, '--accent', bg, 3);
  }
  add(nonText, '--accent-contrast', '--control-border', 3);

  const decorativeReason =
    'Allowlisted decorative pair: card/dividers/scrollbar chrome; interactive control boundaries use --control-border*.';
  add(waived, '--border', '--bg-surface', 3, { reason: decorativeReason });
  add(waived, '--border', '--bg-canvas', 3, { reason: decorativeReason });
  add(waived, '--border-strong', '--bg-surface', 3, { reason: decorativeReason });
  add(waived, '--border-strong', '--bg-canvas', 3, { reason: decorativeReason });

  return { text, nonText, waived };
}

function evaluate(check, combos) {
  const perCombo = [];
  let worst = null;
  for (const combo of combos) {
    const fgValue = combo.tokens[check.fg];
    const bgValue = combo.tokens[check.bg];
    if (!fgValue) {
      throw new Error(`Missing token ${check.fg} in ${combo.name}`);
    }
    if (!bgValue) {
      throw new Error(`Missing token ${check.bg} in ${combo.name}`);
    }
    const ratio = contrastRatio(fgValue, bgValue);
    perCombo.push({ combo: combo.name, ratio });
    if (!worst || ratio < worst.ratio) {
      worst = { combo: combo.name, ratio };
    }
  }
  return {
    ...check,
    perCombo,
    worst,
    pass: worst.ratio >= check.min - 1e-9
  };
}

function main() {
  let css;
  try {
    css = readFileSync(TOKENS_PATH, 'utf8');
  } catch (error) {
    throw new Error(`Unable to read tokens.css at ${TOKENS_PATH}: ${error instanceof Error ? error.message : error}`, {
      cause: error
    });
  }

  const tokens = parseTokens(css);
  const combos = buildCombos(tokens);
  const checks = buildChecks();
  const textRows = checks.text.map((check) => evaluate(check, combos));
  const nonTextRows = checks.nonText.map((check) => evaluate(check, combos));
  const waivedRows = checks.waived.map((check) => evaluate(check, combos));
  const lines = [];
  let failures = 0;

  lines.push('CoTask contrast audit — packages/ui/src/tokens.css');
  lines.push(
    `Combinations (${combos.length}): light/dark × default + ${ACCENTS.join(', ')}; thresholds: text 4.5:1, non-text 3:1`
  );
  lines.push('');

  const printGroup = (title, rows, kind) => {
    lines.push(title);
    for (const row of rows) {
      const ratio = row.worst.ratio.toFixed(2).padStart(5);
      const threshold = row.min.toFixed(1);
      if (kind === 'waived') {
        lines.push(
          `  WAIVE ${ratio} (min ${threshold})  ${row.fg} on ${row.bg}  [worst ${row.worst.combo}] — ${row.reason}`
        );
      } else {
        const tag = row.pass ? 'PASS ' : 'FAIL ';
        lines.push(
          `  ${tag} ${ratio} (min ${threshold})  ${row.fg} on ${row.bg}  [worst ${row.worst.combo}]`
        );
        if (!row.pass) {
          failures += 1;
          const failing = row.perCombo
            .filter((entry) => entry.ratio < row.min - 1e-9)
            .map((entry) => `${entry.combo}=${entry.ratio.toFixed(2)}`);
          lines.push(`        below threshold: ${failing.join(', ')}`);
        }
      }
      if (verbose) {
        for (const entry of row.perCombo) {
          lines.push(`        ${entry.combo}: ${entry.ratio.toFixed(2)}`);
        }
      }
    }
    lines.push('');
  };

  printGroup(`Text pairs (WCAG AA, min 4.5:1) — ${textRows.length} pairs`, textRows, 'enforced');
  printGroup(`Non-text pairs (WCAG 1.4.11, min 3:1) — ${nonTextRows.length} pairs`, nonTextRows, 'enforced');
  printGroup(`Allowlisted decorative pairs (waived) — ${waivedRows.length} pairs`, waivedRows, 'waived');

  console.log(lines.join('\n'));
  console.log(
    `Result: ${failures === 0 ? 'PASS' : 'FAIL'} — ${textRows.length + nonTextRows.length} enforced pairs, ` +
      `${waivedRows.length} waived, ${failures} failure(s).`
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

try {
  main();
} catch (error) {
  console.error(`check-contrast: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
