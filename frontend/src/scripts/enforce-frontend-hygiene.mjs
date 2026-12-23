import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const frontendRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(frontendRoot, 'src');

const violations = {
  jsxInSrc: [],
  generatedBindingsInComponents: [],
  createPortalOutsideSharedUi: [],
  bespokeModalShellOutsideSharedUi: [],
  workflowImportsInViewers: [],
  paletteClasses: [],
};

// Fixed Tailwind colors ignore the app theme. Colors belong in src/index.css.
const PALETTE_CLASS = /(?<![\w-])(?:(?:[a-z]+(?:-[a-z]+)*|--color)-|colors\.)(?:slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)[-.](?:50|[1-9]00|950)(?![\w-])/g;
const ALLOWED_PALETTE_CLASSES = {
  // The legend names the purple that the 3D overlay draws where both models overlap.
  'src/viewers/components/diff/Model3DDiffViewer.tsx': ['text-purple-600', 'text-purple-400'],
};
const unusedExceptions = new Set(
  Object.entries(ALLOWED_PALETTE_CLASSES).flatMap(([file, names]) => names.map((name) => `${file} ${name}`)),
);

const normalize = (p) => p.split(path.sep).join('/');
const isSharedUiFile = (relPath) => relPath.startsWith('src/shared/ui/');

function hasBespokeModalShell(source) {
  const hasFixedFullscreenWrapper = /class(Name)?\s*=\s*["'`][^"'`]*\bfixed\s+inset-0\b[^"'`]*["'`]/.test(source);
  const hasModalBackdrop = /class(Name)?\s*=\s*["'`][^"'`]*\bbg-black\/(?:75|80)\b[^"'`]*\bbackdrop-blur/.test(source);
  const hasDialogSemantics = /role\s*=\s*["'](?:dialog|alertdialog)["']|aria-modal\s*=\s*["']true["']/.test(source);

  return (hasFixedFullscreenWrapper && hasModalBackdrop)
    || (hasFixedFullscreenWrapper && hasDialogSemantics);
}

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const absPath = path.join(dir, entry.name);
    const relPath = normalize(path.relative(frontendRoot, absPath));

    if (entry.isDirectory()) {
      const generatedBindingsPattern = /^src\/components\/.*\/frontend\/bindings(?:\/|$)/;
      if (generatedBindingsPattern.test(relPath)) {
        violations.generatedBindingsInComponents.push(relPath);
      }

      await walk(absPath);
      continue;
    }

    if (entry.isFile() && relPath.startsWith('src/') && relPath.endsWith('.jsx')) {
      violations.jsxInSrc.push(relPath);
      continue;
    }

    if (entry.isFile() && relPath.startsWith('src/') && /\.(ts|tsx|js|jsx|mjs)$/.test(relPath)) {
      const source = await fs.readFile(absPath, 'utf8');
      if (relPath.startsWith('src/viewers/') && !/\.test[.-]/.test(relPath)) {
        // Include type imports, re-exports and lazy imports. Workflow adapters live with their callers.
        for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
          if (/(^|\/)(features|domain\/auth|domain\/repo\/(?:services\/repo-commands|hooks\/useChangeRequestReview)|bindings\/iofabrik\/services\/(?:githubservice|integrationsessionservice|index))([./]|$)/i.test(fileName)) {
            violations.workflowImportsInViewers.push(relPath + ' imports ' + fileName);
          }
        }
      }
      source.split('\n').forEach((line, index) => {
        for (const [name] of line.matchAll(PALETTE_CLASS)) {
          if (relPath.startsWith('src/scripts/') || unusedExceptions.delete(`${relPath} ${name}`)) continue;
          if (!ALLOWED_PALETTE_CLASSES[relPath]?.includes(name)) {
            violations.paletteClasses.push(`${relPath}:${index + 1} ${name}`);
          }
        }
      });

      const usesCreatePortal = /\bcreatePortal\s*\(|import\s*\{[^}]*\bcreatePortal\b[^}]*\}\s*from\s*['\"]react-dom['\"]/.test(source);

      if (
        relPath !== 'src/shared/ui/dialog-base.tsx'
        && usesCreatePortal
      ) {
        violations.createPortalOutsideSharedUi.push(relPath);
      }

      if (!isSharedUiFile(relPath) && hasBespokeModalShell(source)) {
        violations.bespokeModalShellOutsideSharedUi.push(relPath);
      }
    }
  }
}

function printSection(title, values) {
  if (values.length === 0) {
    return;
  }

  console.error(`\n${title}`);
  for (const value of values) {
    console.error(` - ${value}`);
  }
}

async function main() {
  await walk(srcRoot);
  for (const exception of unusedExceptions) {
    violations.paletteClasses.push(`${exception} is no longer used; remove the exception`);
  }

  const hasViolations = Object.values(violations).some(files => files.length > 0);

  if (hasViolations) {
    console.error('Frontend hygiene checks failed.');
    printSection('Shared viewers must receive workflow data through their inputs:', violations.workflowImportsInViewers);
    printSection('Disallowed .jsx files under frontend/src:', violations.jsxInSrc);
    printSection(
      'Disallowed generated bindings paths under src/components/**/frontend/bindings:',
      violations.generatedBindingsInComponents,
    );
    printSection(
      'Disallowed createPortal usage outside src/shared/ui/dialog-base.tsx:',
      violations.createPortalOutsideSharedUi,
    );
    printSection(
      'Disallowed bespoke fullscreen modal shells outside src/shared/ui:',
      violations.bespokeModalShellOutsideSharedUi,
    );
    printSection(
      'Fixed palette colors. Use the theme classes from src/index.css, such as text-theme-error:',
      violations.paletteClasses,
    );
    process.exitCode = 1;
    return;
  }

  console.log('Frontend hygiene checks passed.');
}

main().catch((error) => {
  console.error('Failed to run frontend hygiene checks:', error);
  process.exitCode = 1;
});
