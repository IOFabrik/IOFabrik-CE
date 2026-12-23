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
