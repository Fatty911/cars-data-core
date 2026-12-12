// The release tool embeds this block in each site's existing JavaScript bundle.
const CarsCore = (() => {
  function groupEvidence(facts, keyOf, scopeOf) {
    const groups = new Map();
    const byScope = new Map();
    for (const fact of facts) {
      const key = keyOf(fact);
      const scope = scopeOf(fact);
      if (!byScope.has(scope)) byScope.set(scope, new Set());
      byScope.get(scope).add(key);
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(fact.source);
    }
    return { groups, byScope };
  }

  function hasConflict(byScope) {
    return Array.from(byScope.values()).some(values => values.size > 1);
  }

  function withinBounds(values, lower, upper) {
    const min = String(lower ?? '').trim();
    const max = String(upper ?? '').trim();
    return Boolean(values && values.length && values.every(value =>
      (!min || value >= Number(min)) && (!max || value <= Number(max))));
  }

  function sortRows(rows, levels, sourceCount, compare, sourceField) {
    const bySource = levels.find(level => level.field === sourceField);
    const counts = new Map();
    if (bySource || !levels.length) {
      for (const row of rows) counts.set(row, sourceCount(row));
    }
    return rows.slice().sort((left, right) => {
      if (bySource || !levels.length) {
        const delta = counts.get(left) - counts.get(right);
        if (delta) return bySource?.dir === 'asc' ? delta : -delta;
      }
      for (const level of levels) {
        if (level.field === sourceField) continue;
        const order = compare(left, right, level);
        if (order) return order;
      }
      return 0;
    });
  }

  return { groupEvidence, hasConflict, withinBounds, sortRows };
})();
