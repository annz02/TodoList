import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestLoader } from './_vite.mjs';

describe('src/ai/helpers.ts & tools/prompt', () => {
  let loader;
  let helpers;
  let tools;
  let prompt;

  before(async () => {
    loader = await createTestLoader();
    helpers = await loader.load('/src/ai/helpers.ts');
    tools = await loader.load('/src/ai/tools.ts');
    prompt = await loader.load('/src/ai/prompt.ts');
  });

  after(async () => {
    await loader.close();
  });

  it('normalizes AI date/time inputs into local YYYY-MM-DDTHH:mm', () => {
    const now = new Date(2026, 11, 30, 15, 45, 0);
    assert.equal(helpers.normalizeAIDateTime('现在', now), '2026-12-30T15:45');
    assert.equal(helpers.normalizeAIDateTime('2026-12-31', now), '2026-12-31T00:00');
    assert.equal(helpers.normalizeAIDateTime('2026/1/5 9:30', now), '2026-01-05T09:30');
    assert.equal(helpers.normalizeAIDateTime('2026年12月31日 18：00', now), '2026-12-31T18:00');
  });

  it('validates task time ranges strictly', () => {
    const now = new Date(2026, 11, 30, 15, 0, 0);
    assert.ok(helpers.validateTaskTimeRange('2026-12-30T14:00', undefined, now));
    assert.ok(helpers.validateTaskTimeRange('2026-12-30T16:00', '2026-12-30T15:30', now));
    assert.equal(helpers.validateTaskTimeRange('2026-12-30T16:00', '2026-12-30T18:00', now), undefined);
  });

  it('resolves date range bounds for today, this_week, last_7_days, and explicit bounds', () => {
    // 2026-12-30 is Wednesday
    const wed = new Date(2026, 11, 30, 10, 0, 0);
    assert.deepEqual(helpers.resolveDateRangeBounds('today', wed), {
      start: '2026-12-30',
      end: '2026-12-30',
    });
    assert.deepEqual(helpers.resolveDateRangeBounds('this_week', wed), {
      start: '2026-12-28',
      end: '2027-01-03',
    });
    assert.deepEqual(helpers.resolveDateRangeBounds('last_7_days', wed), {
      start: '2026-12-24',
      end: '2026-12-30',
    });
    assert.deepEqual(helpers.resolveDateRangeBounds(undefined, wed, '2026-12-20', '2026-12-25'), {
      start: '2026-12-20',
      end: '2026-12-25',
    });
  });

  it('parses DeepSeek DSML tool call blocks accurately', () => {
    const raw =
      '<｜DSML｜invoke name="create_note"><｜DSML｜parameter name="title">周会纪要</｜DSML｜parameter><｜DSML｜parameter name="content">跟进发布</｜DSML｜parameter></｜DSML｜invoke>';
    const calls = helpers.parseDSMLToolCalls(raw);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].function.name, 'create_note');
    assert.deepEqual(JSON.parse(calls[0].function.arguments), {
      title: '周会纪要',
      content: '跟进发布',
    });
  });

  it('disambiguates multiple matching tasks and notes safely', () => {
    const tasks = [
      { id: 't1', title: '前端重构', completed: false, timeText: '' },
      { id: 't2', title: '前端测试', completed: false, timeText: '' },
    ];
    const amb = helpers.findMatchingTasks(tasks, '前端');
    assert.equal(amb.ambiguous, true);
    assert.equal(amb.candidates.length, 2);

    const exact = helpers.findMatchingTasks(tasks, '前端重构');
    assert.equal(exact.match?.id, 't1');

    const notes = [
      { id: 'n1', title: '会议记录', content: '上线时间确认', pinned: false, createdAt: '', updatedAt: '' },
      { id: 'n2', title: '账号备忘', content: '测试服务器 IP', pinned: true, createdAt: '', updatedAt: '' },
    ];
    assert.equal(helpers.findMatchingNotes(notes, '测试服务器').match?.id, 'n2');
  });

  it('exposes note tools, period summary tool, and accurate system prompt', () => {
    const localOnly = tools.getActiveTools(false).map((t) => t.function.name);
    assert.ok(localOnly.includes('get_period_summary'));
    assert.ok(localOnly.includes('query_notes'));
    assert.ok(localOnly.includes('create_note'));
    assert.ok(localOnly.includes('update_note'));
    assert.ok(localOnly.includes('convert_note_to_todo'));
    assert.ok(!localOnly.includes('web_search'));

    const withWeb = tools.getActiveTools(true).map((t) => t.function.name);
    assert.ok(withWeb.includes('web_search'));
    assert.ok(withWeb.includes('fetch_webpage'));

    const sys = prompt.buildSystemPrompt({
      hasApiKey: true,
      endpoint: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    });
    assert.ok(sys.includes('get_period_summary'));
    assert.ok(sys.includes('query_notes'));
    assert.ok(!sys.includes('优先级'));
  });
});
