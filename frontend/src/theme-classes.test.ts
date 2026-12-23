import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { compile } from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';

const SOURCE = join(process.cwd(), 'src');
const THEME_CLASS = /(?<![\w-])(?:[a-z-]+:)*(?:bg|text|border(?:-[lrtbxy])?|divide|ring|ring-offset|outline|fill|stroke|decoration|from|via|to)-(?:theme-[a-z]+(?:-[a-z0-9]+)*|shell-divider|viewer-header|accent-primary)(?:\/\d+)?(?![\w-])/g;

function themeClassesInSource(): string[] {
  const classes = new Set<string>();
  for (const file of readdirSync(SOURCE, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
    for (const [name] of readFileSync(join(SOURCE, file), 'utf8').matchAll(THEME_CLASS)) classes.add(name);
  }
  return [...classes];
}

describe('theme classes', () => {
  let build: (classes: string[]) => string;

  beforeAll(async () => {
    const tailwind = createRequire(import.meta.url).resolve('tailwindcss/index.css');
    const css = readFileSync(join(SOURCE, 'index.css'), 'utf8').replace('@import "ladder-visualizer/styles";', '');
    const compiler = await compile(css, {
      base: SOURCE,
      loadStylesheet: async (_id, base) => ({ path: tailwind, base, content: readFileSync(tailwind, 'utf8') }),
    });
    build = classes => compiler.build(classes);
  });

  it('generates CSS for every theme class used in the source', () => {
    const classes = themeClassesInSource();
    expect(classes.length).toBeGreaterThan(40);
    const css = build(classes).replace(/\\/g, '');
    // The lookahead keeps `x/50` or `x-y` from standing in for a missing `x`.
    expect(classes.filter(name => !new RegExp(`\\.${name}(?![\\w/-])`).test(css))).toEqual([]);
  });

  it('applies the opacity suffix instead of painting a solid color', () => {
    expect(build(['bg-theme-added/20'])).toMatch(/color-mix\([^;]*20%/);
  });
});

describe('text contrast', () => {
  const css = readFileSync(join(SOURCE, 'index.css'), 'utf8').replace(/\r\n/g, '\n');
  const palette = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8');

  // Follows var() and Tailwind neutral references, and returns the relative luminance of a gray or hex color.
  function luminance(theme: string, name: string): number {
    const value = new RegExp(`--color-${name}: ([^;]+);`).exec(theme)![1];
    const reference = /^var\(--color-([\w-]+)\)$/.exec(value);
    if (reference) return luminance(theme, reference[1]);
    const neutral = /^theme\(colors\.neutral\.(\d+)\)$/.exec(value);
    if (neutral) return (Number(new RegExp(`--color-neutral-${neutral[1]}: oklch\\(([\\d.]+)% 0 0\\)`).exec(palette)![1]) / 100) ** 3;
    const [r, g, b] = /^#(..)(..)(..)$/.exec(value)!.slice(1)
      .map(part => parseInt(part, 16) / 255)
      .map(part => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(theme: string, first: string, second: string): number {
    const [dark, light] = [luminance(theme, first), luminance(theme, second)].sort((a, b) => a - b);
    return (light + 0.05) / (dark + 0.05);
  }

  it.each([':root', '.dark'])('keeps %s text readable and its levels apart', selector => {
    const theme = css.split(`\n${selector} {\n`)[1].split('\n}')[0];
    const pairs = [
      ...['bg-base', 'bg-surface', 'bg-elevated'].map(surface => ['text-muted', surface]),
      ['text-placeholder', 'bg-muted'],
      ['text-primary', 'info-bg'],
      ...['bg-muted', 'success-bg', 'error-bg', 'warning-bg'].map(surface => ['text-secondary', surface]),
    ];
    expect(pairs.filter(([text, surface]) => contrast(theme, text, surface) < 4.5)).toEqual([]);
    expect(contrast(theme, 'text-secondary', 'text-muted')).toBeGreaterThan(1.25);
    expect(contrast(theme, 'text-primary', 'text-secondary')).toBeGreaterThan(1.25);
  });
});
