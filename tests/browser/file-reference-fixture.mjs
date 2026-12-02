import { PACKAGE_VERSION } from '../panel-fixture.ts';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const fileSourceCases = [
  {
    file: 'source-boundaries.ts',
    label: '空行与重复文本',
    text: '// 中文🙂\r\n\rconst repeated = 1;\r\nconst repeated = 1;\r\n\r\n',
    anchor: '#L3-L4',
  },
  {
    file: 'source-no-eol.ts',
    label: '没有末尾换行',
    text: 'const title = "中文🙂";\n\nconst final = true;',
    anchor: '',
  },
  { file: 'blank-lines.note', label: '连续空行', text: '\n\n\n', anchor: '' },
];

const orderSource = [
  '{',
  '  // Delimiters in a comment ([{}]).',
  '  "orders": [',
  '    {',
  '      "id": "ORD-0600",',
  '      "customer": {',
  '        "name": "示例客户🙂",',
  '        "region": "华东",',
  '      },',
  '    },',
  '  ],',
  '  "metadata": {',
  '    "note": "Keep this section folded",',
  '  },',
  '}',
  '',
].join('\r\n');

export async function startFileReferenceFixture() {
  const { startServer } = await import(new URL('../runtime-fixture.ts', import.meta.url).href);
  const root = await mkdtemp(join(tmpdir(), 'paneon-file-references-'));
  let service;
  try {
    await mkdir(join(root, 'docs'));
    const source =
      Array.from({ length: 180 }, (_, i) =>
        i === 153
          ? `export const line154 = '${'longValue'.repeat(32)}';`
          : `export const line${i + 1} = ${i + 1};`,
      ).join('\n') + '\n';
    await writeFile(join(root, 'source.ts'), source);
    await writeFile(join(root, 'docs/source.ts'), 'export const documentRelative = true;\n');
    await writeFile(join(root, '文件 名.ts'), 'export const unicodePath = true;\n');
    await writeFile(
      join(root, 'source-cr.ts'),
      'const first = 1;\rconst second = 2;\rconst third = 3;',
    );
    await writeFile(join(root, 'plain.txt'), 'First 😀\r\nSecond plain\rThird');
    await writeFile(join(root, 'orders.jsonc'), orderSource);
    await writeFile(join(root, 'empty.txt'), '');
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2]));
    await writeFile(join(root, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 65));
    for (const example of fileSourceCases) await writeFile(join(root, example.file), example.text);
    const entry = join(root, 'panel.tsx');
    const markdown = [
      '# Markdown 文件引用',
      '点击本地文件，在抽屉中阅读源码；关闭后保留原文位置。',
      '1. 行内代码：`source.ts`',
      '2. [相对路径](./source.ts)',
      `3. [绝对路径](${join(root, 'source.ts')})`,
      '4. [source.ts:153–159](./source.ts#L153-L159)',
      `5. [file:// 本地文件](${pathToFileURL(join(root, 'source.ts')).href}#L8) · [VS Code](vscode://file${root}/source.ts:153)`,
      '6. [HTTPS 网页](https://example.com/)',
      '7. [订单 JSONC](./orders.jsonc#L7-L8)',
      '## 异常情况',
      '[不存在](./missing.ts) · [空文件](./empty.txt) · [二进制](./binary.bin) · [过大文件](./large.txt) · [超出行号](./source.ts#L999) · [目录](./docs/)',
      '[中文路径](./文件%20名.ts#L1) · [CR 换行](./source-cr.ts#L2) · [纯文本与 CRLF](./plain.txt)',
      fileSourceCases
        .map(({ label, file, anchor }) => `[${label}](./${file}${anchor})`)
        .join(' · '),
    ].join('\n\n');
    await writeFile(
      entry,
      `
import { agent, annotationValueSchema, definePanel, z } from '@qoggy/paneon/sdk';
import { useRef, useState } from 'react';
import { Markdown, Page, UIProvider, useUI, usePageAnnotations } from '@qoggy/paneon/ui';
function ReaderSnapshot() {
  const [generation,setGeneration] = useState(0);
  const calls = useRef(0);
  const cached = useRef({path:'/snapshot.ts',text:'export const retained = 1;'});
  const ui = useUI();
  return <UIProvider ui={ui} onReadFile={async () => {
    const call = ++calls.current;
    cached.current.text = 'export const retained = ' + call + ';';
    if (call === 1) setTimeout(() => { cached.current.text = 'export const cacheUpdated = true;'; setGeneration(1); },100);
    return cached.current;
  }}><div data-reader-generation={generation}><Markdown>{'[读取器快照](./snapshot.ts)'}</Markdown></div></UIProvider>;
}
function Panel() {
  usePageAnnotations<string>({onSubmit: async value => { await agent.emit('annotations',value); }});
  return <Page title="文件引用验收"><Markdown annotationTarget="main">{${JSON.stringify(markdown)}}</Markdown>
    <Markdown sourcePath="docs/plan.md">{'[按文档目录解析](./source.ts)'}</Markdown>
    <Markdown components={{a:({children})=><strong data-custom-link="">{children}</strong>}}>{'[自定义链接](https://example.com)'}</Markdown>
    <ReaderSnapshot />
  </Page>;
}
export default definePanel({id:'file-references', requires:{paneon:'${PACKAGE_VERSION}'},input:z.object({}).strict(), render:Panel});`,
    );
    service = await startServer(join(root, 'runtime'));
    await service.app.inject({
      method: 'POST',
      url: '/api/preferences',
      headers: {
        host: `127.0.0.1:${service.descriptor.port}`,
        authorization: `Bearer ${service.descriptor.controlToken}`,
      },
      payload: { ui: { theme: 'light', language: 'zh-CN' } },
    });
    const panel = await service.runtime.run(entry, root, {}, false);
    return {
      root,
      entry,
      service,
      panel,
      url: `http://127.0.0.1:${service.descriptor.port}/panels/${panel.instanceId}`,
      async stop() {
        await service.stop();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await service?.stop();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
