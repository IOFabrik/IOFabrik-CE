import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { compile } from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';
import { Switch } from './shared/ui/switch';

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

  it('colors the hint of every input, after the Tailwind default', () => {
    const rules = [...build([]).matchAll(/::placeholder\s*\{([^}]*)/g)];
    expect(rules[rules.length - 1][1].trim()).toBe('color: var(--color-text-placeholder);');
  });
});

describe('text contrast', () => {
  const css = readFileSync(join(SOURCE, 'index.css'), 'utf8').replace(/\r\n/g, '\n');
  const palette = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8');

  function oklchLuminance(lightness: number, chroma: number, hue: number): number {
    const [a, b] = [chroma * Math.cos(hue), chroma * Math.sin(hue)];
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const [red, green, blue] = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map(channel => Math.min(1, Math.max(0, channel)));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }

  // Follows var() and Tailwind references, and returns the relative luminance.
  function luminance(theme: string, name: string): number {
    const value = new RegExp(`--color-${name}: ([^;]+);`).exec(theme)![1];
    const reference = /^var\(--color-([\w-]+)\)$/.exec(value);
    if (reference) return luminance(theme, reference[1]);
    const tailwind = /^theme\(colors\.(\w+)\.(\d+)\)$/.exec(value);
    if (tailwind) {
      const [l, c, h] = new RegExp(`--color-${tailwind[1]}-${tailwind[2]}: oklch\\(([\\d.]+)% ([\\d.]+) ([\\d.]+)\\)`).exec(palette)!.slice(1).map(Number);
      return oklchLuminance(l / 100, c, h * Math.PI / 180);
    }
    const [r, g, b] = /^#(..)(..)(..)$/.exec(value)!.slice(1)
      .map(part => parseInt(part, 16) / 255)
      .map(part => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(theme: string, first: string, second: string): number {
    const [dark, light] = [luminance(theme, first), luminance(theme, second)].sort((a, b) => a - b);
    return (light + 0.05) / (dark + 0.05);
  }

  function themeColors(selector: string): string {
    return css.split(`\n${selector} {\n`)[1].split('\n}')[0];
  }

  it.each([':root', '.dark'])('keeps %s text readable and its levels apart', selector => {
    const theme = themeColors(selector);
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

  it.each([':root', '.dark'])('makes a %s switch stand out more when it is on', selector => {
    const theme = `${themeColors(selector)}\n${themeColors(':root')}`;
    for (const surface of ['bg-base', 'bg-surface', 'bg-elevated', 'bg-muted']) {
      expect(contrast(theme, 'switch-off', surface)).toBeLessThan(contrast(theme, 'action', surface));
    }
    const whiteKnob = 1.05 / (luminance(theme, 'switch-off') + 0.05);
    expect(whiteKnob).toBeGreaterThan(4.5);
  });

  it('uses those colors in the switch', () => {
    const { rerender } = render(createElement(Switch, { checked: false }));
    expect(screen.getByRole('switch')).toHaveClass('bg-(--color-switch-off)');
    rerender(createElement(Switch, { checked: true }));
    expect(screen.getByRole('switch')).toHaveClass('bg-theme-action');
  });
});
