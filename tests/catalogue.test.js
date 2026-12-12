const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = vm.runInNewContext(fs.readFileSync('catalogue.js', 'utf8') + '\nCarsCore');

test('price ranges include every comparable observation and preserve zero', () => {
  assert.equal(core.withinBounds([0, 3], 0, 3), true);
  assert.equal(core.withinBounds([10, 20], '', 15), false);
  assert.equal(core.withinBounds([], 0, 10), false);
});

test('source priority is only the default unless explicitly selected', () => {
  const rows = [{count: 1, year: 2026}, {count: 2, year: 2025}];
  const sort = levels => core.sortRows(rows, levels, row => row.count,
    (a, b) => b.year - a.year, 'sources');
  assert.equal(sort([])[0].year, 2025);
  assert.equal(sort([{field: 'year'}])[0].year, 2026);
  assert.equal(sort([{field: 'sources', dir: 'asc'}])[0].year, 2026);
  assert.equal(rows[0].year, 2026);
});

test('parse source counts once and preserve the input order for ties', () => {
  const rows = [1, 4, 2, 4, 2, 3].map((count, id) => ({ count, id }));
  let reads = 0;
  const result = core.sortRows(rows, [{field: 'sources', dir: 'desc'}],
    row => { reads += 1; return row.count; }, () => assert.fail('redundant comparison'), 'sources');
  assert.equal(reads, rows.length);
  assert.deepEqual(result.map(row => row.id), [1, 3, 5, 2, 4, 0]);
});

test('a conflict must be within one scope', () => {
  const facts = [{source: 'a', cycle: 'x', value: 3}, {source: 'b', cycle: 'y', value: 4}];
  const audit = () => core.groupEvidence(facts, f => f.value, f => f.cycle);
  assert.equal(core.hasConflict(audit().byScope), false);
  facts[1].cycle = 'x';
  assert.equal(core.hasConflict(audit().byScope), true);
});
