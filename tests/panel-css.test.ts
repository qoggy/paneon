import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { compilePanel } = (await import(
  '../dist/compiler/' + 'index.js'
)) as typeof import('../src/compiler/index.js');

void test('author variants follow library base utilities and author classes use the library theme', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'paneon-panel-css-')));
  try {
    const entry = join(root, 'panel.tsx');
    writeFileSync(
      entry,
      `import {definePanel,z} from '@qoggy/paneon/sdk';
import {Page} from '@qoggy/paneon/ui';
function Panel(){return <Page title="CSS"><div className="flex-col md:flex-row hidden md:block">a</div><div className="bg-primary/15 bg-sidebar-accent">b</div></Page>}
export default definePanel({id:'panel-css',requires:{paneon:'*'},input:z.object({}),render:Panel});`,
    );
    const { manifest, directory } = await compilePanel(entry, join(root, 'build'));
    const stylesheets = manifest.assets.filter((asset) => asset.endsWith('.css'));
    const css = stylesheets
      .map((asset) => readFileSync(join(directory, 'client', asset), 'utf8'))
      .join('\n');
    const rules = (selector: string) =>
      [...css.matchAll(new RegExp(`${selector.replace(/[.\\/:]/g, '\\$&')}\\s*\\{`, 'g'))].map(
        (match) => match.index,
      );
    // The library itself uses flex-col and hidden; a second copy after the
    // author's variants would override them at every width.
    for (const [base, variant] of [
      ['.flex-col', '.md\\:flex-row'],
      ['.hidden', '.md\\:block'],
    ]) {
      const bases = rules(base);
      const variants = rules(variant);
      assert.equal(bases.length, 1, `${base} must be generated once`);
      assert.equal(variants.length, 1, `${variant} must be generated once`);
      assert.ok(bases[0] < variants[0], `${variant} must follow ${base}`);
    }
    // Opacity modifiers add a color-mix rule under @supports, so count presence only.
    for (const selector of ['.bg-primary\\/15', '.bg-sidebar-accent'])
      assert.ok(rules(selector).length > 0, `${selector} must resolve the library theme`);
    // Rebuilt UI styles must invalidate reuse of this artifact.
    assert.ok(
      Object.keys(manifest.reuse?.files ?? {}).some((path) =>
        path.endsWith(join('dist', 'ui', 'styles', 'library.css')),
      ),
      'UI styles must be recorded for artifact reuse',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
