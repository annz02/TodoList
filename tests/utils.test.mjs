import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestLoader } from './_vite.mjs';

describe('src/utils/markdown.ts, pathUtils.ts, categoryColor.ts', () => {
  let loader;
  let markdown;
  let pathUtils;
  let categoryColor;

  before(async () => {
    loader = await createTestLoader();
    markdown = await loader.load('/src/utils/markdown.ts');
    pathUtils = await loader.load('/src/utils/pathUtils.ts');
    categoryColor = await loader.load('/src/utils/categoryColor.ts');
  });

  after(async () => {
    await loader.close();
  });

  it('strips DeepSeek DSML tool tags cleanly', () => {
    const raw =
      '前置说明<｜DSML｜invoke name="get_today_tasks"></｜DSML｜invoke>后置说明';
    assert.equal(markdown.cleanDSMLTags(raw), '前置说明后置说明');
  });

  it('parses local and remote git paths accurately', () => {
    const remote = pathUtils.parsePathDisplay('https://github.com/annz02/TodoList.git');
    assert.equal(remote.isRemote, true);
    assert.equal(remote.projectName, 'TodoList');
    assert.equal(remote.parentPath, 'github.com/annz02');

    const local = pathUtils.parsePathDisplay('D:\\AnnProjects\\TodoList');
    assert.equal(local.isRemote, false);
    assert.equal(local.projectName, 'TodoList');
    assert.equal(local.parentPath, 'D:/AnnProjects/');
  });

  it('maps known semantic categories to palette themes', () => {
    assert.equal(categoryColor.getCategoryTheme('开发')?.id, 'green');
    assert.equal(categoryColor.getCategoryTheme('工作')?.id, 'blue');
    assert.equal(categoryColor.getCategoryTheme('未知分类'), null);
    assert.equal(categoryColor.matchPaperTheme('#10b981')?.id, 'green');
  });
});
