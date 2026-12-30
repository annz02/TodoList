import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestLoader } from './_vite.mjs';

describe('src/utils/date.ts', () => {
  let loader;
  let dateUtils;

  before(async () => {
    loader = await createTestLoader();
    dateUtils = await loader.load('/src/utils/date.ts');
  });

  after(async () => {
    await loader.close();
  });

  it('parses YYYY-MM-DD as local midnight without UTC off-by-one shift', () => {
    const d = dateUtils.parseLocalDate('2026-12-30');
    assert.ok(d instanceof Date);
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 11);
    assert.equal(d.getDate(), 30);
    assert.equal(d.getHours(), 0);
    assert.equal(dateUtils.toYYYYMMDD('2026-12-30'), '2026-12-30');
  });

  it('handles isTodayTask across ranges, overdue, future, and completed tasks', () => {
    const now = new Date(2026, 11, 30, 14, 0, 0);

    // Spanning today
    assert.equal(
      dateUtils.isTodayTask(
        { id: '1', title: 'span', completed: false, timeText: '', startTime: '2026-12-28T09:00', dueDate: '2026-12-31T18:00' },
        now,
      ),
      true,
    );

    // Future task excluded
    assert.equal(
      dateUtils.isTodayTask(
        { id: '2', title: 'future', completed: false, timeText: '', startTime: '2026-12-31T09:00', dueDate: '2026-12-31T18:00' },
        now,
      ),
      false,
    );

    // Overdue pending task included
    assert.equal(
      dateUtils.isTodayTask(
        { id: '3', title: 'overdue', completed: false, timeText: '', startTime: '2026-12-25T09:00', dueDate: '2026-12-28T18:00' },
        now,
      ),
      true,
    );

    // Overdue completed task excluded
    assert.equal(
      dateUtils.isTodayTask(
        { id: '4', title: 'done-past', completed: true, timeText: '', dueDate: '2026-12-28T18:00', completedAt: '2026-12-28' },
        now,
      ),
      false,
    );
  });

  it('computes exact overdue days only for pending past tasks', () => {
    const now = new Date(2026, 11, 30, 16, 0, 0);
    assert.equal(
      dateUtils.getOverdueDays({ id: '1', title: 'a', completed: false, timeText: '', dueDate: '2026-12-27T18:00' }, now),
      3,
    );
    assert.equal(
      dateUtils.getOverdueDays({ id: '2', title: 'b', completed: true, timeText: '', dueDate: '2026-12-27T18:00' }, now),
      0,
    );
    assert.equal(
      dateUtils.getOverdueDays({ id: '3', title: 'c', completed: false, timeText: '', dueDate: '2026-12-30T18:00' }, now),
      0,
    );
    assert.equal(
      dateUtils.getOverdueDays({ id: '4', title: 'd', completed: false, timeText: '' }, now),
      0,
    );
  });

  it('formats note timestamps for today, yesterday, current year, and prior year', () => {
    const now = new Date(2026, 11, 30, 16, 0, 0);
    assert.equal(dateUtils.formatNoteTimestamp(new Date(2026, 11, 30, 9, 5), now), '今天 09:05');
    assert.equal(dateUtils.formatNoteTimestamp(new Date(2026, 11, 29, 14, 32), now), '昨天 14:32');
    assert.equal(dateUtils.formatNoteTimestamp(new Date(2026, 10, 3, 8, 0), now), '11月3日 08:00');
    assert.equal(dateUtils.formatNoteTimestamp(new Date(2025, 4, 1, 8, 0), now), '2025年5月1日');
  });
});
