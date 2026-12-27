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

  // Resolve one member of a group. classify(fact) returns [key, state] or
  // null to skip. A null key denotes the whole group and can only veto.
  // Keep optional qualification on mixed reports. No evidence returns null.
  function resolveAvailability(facts, target, classify) {
    let result = null;
    for (const fact of facts) {
      const evidence = classify(fact);
      if (evidence == null) continue;
      const [key, state] = evidence;
      if (state === 'absent' && (key === null || key === target)) return 'absent';
      if (key == null || key !== target) continue;
      if (state === 'optional' || (state === 'standard' && result === null)) result = state;
    }
    return result;
  }

  // Adapters supply eligible candidates and their scoped keys. Keep collisions
  // distinct from absent keys so a lookup can reject an ambiguous fallback.
  function uniqueIndex(candidates, keyOf) {
    const index = new Map();
    for (const candidate of candidates) {
      const key = keyOf(candidate);
      if (key == null || key === '') continue;
      index.set(key, index.has(key) ? null : candidate);
    }
    return index;
  }

  function withinBounds(values, lower, upper) {
    const min = String(lower ?? '').trim();
    const max = String(upper ?? '').trim();
    return Boolean(values && values.length && values.every(value =>
      (!min || value >= Number(min)) && (!max || value <= Number(max))));
  }

  // Assess ordered [key, rule] pairs. valuesOf returns comparable reports
  // as an array. Empty or missing reports go to allowMissing. Ordinary filters
  // go straight to matches(row, key, rule, undefined) and never count as checked.
  // Any failure returns null, even after earlier gaps have been recorded.
  function assessConditions(row, rules, {
    isCondition = () => true,
    applicable = () => true,
    valuesOf,
    allowMissing = () => true,
    matches,
  }) {
    const pending = [];
    let checked = 0;
    for (const [key, rule] of rules) {
      let values;
      if (isCondition(row, key, rule)) {
        if (!applicable(row, key, rule)) continue;
        values = valuesOf(row, key, rule);
        if (!values?.length) {
          if (!allowMissing(row, key, rule, values)) return null;
          pending.push(key);
          continue;
        }
        checked++;
      }
      if (!matches(row, key, rule, values)) return null;
    }
    return {pending, checked};
  }

  // assess(row) returns an assessConditions result or null. Keep input order
  // so callers can sort exact matches independently of the review list.
  function partitionMatches(rows, assess, {
    isReview = (_, {pending, checked}) => pending.length === 1 && checked > 0,
    project = (row, {pending}) => ({...row, pending}),
  } = {}) {
    const exact = [];
    const review = [];
    const gaps = [];
    for (const row of rows) {
      const result = assess(row);
      if (result == null) continue;
      if (!result.pending.length) exact.push(project(row, result));
      else if (isReview(row, result)) review.push(project(row, result));
      else gaps.push(result.pending);
    }
    return {exact, review, gaps};
  }

  // Filter one group's partition -> member -> count records. Only partitions
  // with surviving members contribute to the result. An empty subset is null.
  function subsetCounts(breakdown, {acceptPartition = () => true, acceptMember = () => true} = {}) {
    const partitions = [];
    const counts = Object.create(null);
    let total = 0;
    for (const [key, members] of Object.entries(breakdown)) {
      if (!acceptPartition(key)) continue;
      const before = total;
      for (const [member, count] of Object.entries(members)) {
        if (!acceptMember(member)) continue;
        if (!Number.isSafeInteger(count) || count <= 0) throw new RangeError('invalid member count');
        counts[member] = (counts[member] ?? 0) + count;
        total += count;
      }
      if (total > before) partitions.push(key);
    }
    if (!Number.isSafeInteger(total)) throw new RangeError('unsafe total count');
    return total ? {partitions, counts, total} : null;
  }

  // Preserve selected descriptors and their order. An empty search can keep
  // the selected fields available for editing filters.
  function populatedFields(fields, rows, hasValue, { keepWhenEmpty = false } = {}) {
    if (!rows.length && keepWhenEmpty) return fields.slice();
    return fields.filter(field => rows.some(row => hasValue(row, field)));
  }

  // Discover fields across reports without a predefined column list.
  // Check each original value before collapsing aliases across reports.
  function countReportedFields(reports, {
    fieldsOf = report => report,
    isPresent = value => value != null && value !== '',
    keyOf = key => key,
  } = {}) {
    const keys = new Set();
    for (const report of reports) {
      const fields = fieldsOf(report);
      if (fields == null) continue;
      for (const key of Object.keys(fields)) {
        if (isPresent(fields[key], key, report)) keys.add(keyOf(key, report));
      }
    }
    return keys.size;
  }

  // Build a sortRows comparator. Adapters apply direction and priority only
  // to present values. Two missing values tie so the next level can decide.
  function compareByValue(valueOf, compare, isPresent = value => value != null) {
    return (left, right, level) => {
      const a = valueOf(left, level);
      const b = valueOf(right, level);
      const hasA = Boolean(isPresent(a, level));
      const hasB = Boolean(isPresent(b, level));
      if (!hasA || !hasB) return Number(hasB) - Number(hasA);
      return compare(a, b, level);
    };
  }

  // identityOf returns {key, name}. Keep members in input order. Among all
  // values yielded by valuesOf(row), the first row with the best value under
  // compare represents the group. Unranked groups use their first row and
  // sort last. With no valuesOf, breakTies can order groups by name alone.
  function groupRows(rows, identityOf, {
    valuesOf, compare = (a, b) => a - b, isPresent = Number.isFinite, breakTies,
  } = {}) {
    const groups = new Map();
    for (const row of rows) {
      const {key, name} = identityOf(row);
      let group = groups.get(key);
      if (!group) {
        group = {key, name, rows: [], representative: row, rank: null, order: groups.size};
        groups.set(key, group);
      }
      group.rows.push(row);
      if (!valuesOf) continue;
      for (const value of valuesOf(row) ?? []) {
        if (value == null || !isPresent(value)) continue;
        if (group.rank === null || compare(value, group.rank) < 0) {
          group.rank = value;
          group.representative = row;
        }
      }
    }
    const list = Array.from(groups.values());
    if (!valuesOf && !breakTies) return list;
    const compareRank = compareByValue(group => group.rank, compare);
    return list.sort((a, b) => compareRank(a, b) || breakTies?.(a, b) || 0);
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

  const groupEnds = { '(': ')）', '（': ')）', '[': ']］', '［': ']］', '【': '】' };

  // Adapters can add boundaries using offsets in the decoded text. Never
  // delegate characters inside a group, even when separators are nested.
  function splitEnumList(report, extraBoundary) {
    const text = report.replace(/／/g, '/').replace(/＋/g, '+')
      .replace(/＆|&amp;/gi, '&').replace(/&nbsp;/gi, ' ');
    const parts = [];
    const closers = [];
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const ch = text[index];
      if (groupEnds[ch]) {
        closers.push(groupEnds[ch]);
        continue;
      }
      if (')）]］】'.includes(ch)) {
        if (closers.at(-1)?.includes(ch)) closers.pop();
        continue;
      }
      if (closers.length) continue;
      const boundary = /[、，;；\n]/.test(ch)
        || (ch === ',' && !(/\d/.test(text[index - 1]) && /\d/.test(text[index + 1])))
        || (ch === '/' && (/\s/.test(text[index - 1]) || /\s/.test(text[index + 1])))
        || (extraBoundary && extraBoundary(ch, text, start, index));
      if (boundary) {
        parts.push(text.slice(start, index).trim());
        start = index + 1;
      }
    }
    parts.push(text.slice(start).trim());
    return parts.filter(Boolean);
  }

  function enumMembers(reports, split, normalize) {
    const terms = new Set();
    for (const report of reports) {
      for (const part of split(report)) {
        const facets = normalize(part, report);
        for (const facet of Array.isArray(facets) ? facets : [facets]) {
          if (typeof facet === 'string' && facet.trim()) terms.add(facet);
        }
      }
    }
    return Array.from(terms);
  }

  // Pass normalized members directly or supply the same hooks as enumMembers.
  // Sort a fresh array for evidence comparison and encode member boundaries.
  function enumSetKey(reports, split = report => [report], normalize = part => part) {
    return JSON.stringify(enumMembers(reports, split, normalize).sort());
  }

  function matchesEnum(choices, members, previousReports = []) {
    // A saved compound selection keeps its original exact-match semantics.
    const matches = term => choices.includes(term);
    return members.some(matches) || previousReports.some(matches);
  }

  // For conditions where one unselected report vetoes the entire choice.
  function matchesAllChoices(choices, values) {
    return values.length > 0 && values.every(value => choices.includes(value));
  }

  // Neutral roles shared by the catalogues. Consumers supply the one
  // market-specific exclusion and map control IDs to their own data fields.
  function filterLayout(brandExclusion, localKey = id => id) {
    const order = ['remote_start', brandExclusion, 'bluetooth_key', 'auto_headlight',
      'tire_pressure_display', 'bev_heat_pump', 'rain_sensor_wiper'].map(localKey);
    const pinned = new Set(order);
    if (pinned.size !== order.length || order.some(id => typeof id !== 'string' || !id)) {
      throw new TypeError('Missing or duplicate core filter');
    }
    function resetCommon(current, defaults = {}, keep = () => true) {
      // An unchecked core option stays unchecked, even if enabled by default.
      return Object.fromEntries([
        ...Object.entries(defaults).filter(([key]) => !pinned.has(key)),
        ...Object.entries(current).filter(([key, rule]) => pinned.has(key) && keep(rule, key))
      ]);
    }
    function commonGroups(categories, ids) {
      const available = new Set(ids);
      const used = new Set();
      return categories.map(group => ({...group, sections: (group.sections || []).map(section => ({
        ...section, conditionIds: (section.conditionIds || []).filter(id => {
          if (!available.has(id) || pinned.has(id) || used.has(id)) return false;
          used.add(id);
          return true;
        })
      })).filter(s => s.conditionIds.length)})).filter(group => group.sections.length);
    }
    return { order: Object.freeze(order), isCore: id => pinned.has(id), resetCommon, commonGroups };
  }

  // Section controls remain owned by the caller, including range units,
  // localized labels, option policies and existing input listeners.
  function renderFilterGroups(doc, target, categories, {
    makeItem, mobile = false, active = '', count = () => 0,
    caption = (el, group) => { el.textContent = group.label; },
    railLabel = '', paneLabel = '', onTab
  }) {
    const add = (parent, tag, css) => {
      const node = doc.createElement(tag);
      node.className = css;
      parent.appendChild(node);
      return node;
    };
    target.textContent = '';
    if (!categories.length) return '';
    if (!categories.some(group => group.id === active)) active = categories[0].id;
    let rail, pane = target;
    if (mobile) {
      const layout = add(target, 'div', 'mobile-filter-layout');
      rail = add(layout, 'nav', 'major-category-rail');
      rail.setAttribute('role', 'tablist');
      rail.setAttribute('aria-label', railLabel);
      pane = add(layout, 'div', 'minor-content-pane');
      pane.setAttribute('aria-label', paneLabel);
    }
    for (const group of categories) {
      const panel = add(pane, 'section', mobile ? 'mobile-category-panel' : 'condition-major-group');
      if (mobile) {
        const selected = active === group.id;
        const tab = add(rail, 'button', 'major-category-button' + (selected ? ' active' : ''));
        tab.type = 'button';
        tab.id = 'mobile-category-tab-' + group.id;
        tab.dataset.categoryId = panel.dataset.categoryId = group.id;
        panel.id = 'mobile-category-pane-' + group.id;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', panel.id);
        tab.setAttribute('aria-selected', String(selected));
        panel.setAttribute('tabindex', '-1');
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tab.id);
        panel.hidden = !selected;
        caption(add(tab, 'span', 'major-category-label'), group);
        const badge = add(tab, 'span', 'major-category-badge');
        const n = count(group);
        badge.textContent = String(n);
        badge.hidden = !n;
        badge.keys = group.sections.flatMap(section => section.conditionIds);
        if (onTab) tab.addEventListener('click', () => onTab(group.id, panel));
      }
      caption(add(panel, 'h3', mobile ? 'mobile-category-title' : ''), group);
      for (const section of group.sections) {
        const box = add(panel, mobile ? 'section' : 'div', mobile ? 'mobile-minor-section' : 'condition-minor-group');
        const heading = add(box, 'h4', mobile ? 'mobile-minor-title' : '');
        caption(heading, section);
        if (mobile) {
          heading.id = 'mobile-minor-title-' + group.id + '-' + section.id;
          box.setAttribute('aria-labelledby', heading.id);
        }
        const list = mobile ? add(box, 'div', 'mobile-option-grid') : box;
        for (const id of section.conditionIds) {
          const item = makeItem(id);
          if (item) list.appendChild(item);
        }
      }
    }
    return active;
  }

  // One opt-in, offline visual layer. Base styles and market-only panels
  // still work if the host is a static renderer without a browser head.
  function mountCatalogue(doc) {
    const shell = doc.querySelector?.('.app-shell');
    if (!shell || !doc.head || shell.dataset.catalogueLayout) return;
    const sheet = doc.createElement('style');
    sheet.id = 'catalogue-layout';
    sheet.textContent = `
[data-catalogue-layout] {
  --accent:#087f8c; --accent-strong:#045f69; --accent-soft:#e5f5f7;
  --surface:#fff; --surface-soft:#f1f5f7; --border:#dbe3e8; --radius:8px;
  --text:#172026; --muted:#65727c; --catalogue-gap:8px;
}
[data-catalogue-layout] .topbar { align-items:center; gap:12px; border-bottom:1px solid var(--border); }
[data-catalogue-layout] .toolbar { align-items:center; gap:6px; }
[data-catalogue-layout] .toolbar button { border-radius:6px; }
[data-catalogue-layout] .summary-strip { grid-column:1/-1; border-radius:var(--radius); }
[data-catalogue-layout] .summary-label { font-weight:600; }
[data-catalogue-layout] .center-filters { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; }
[data-catalogue-layout] .center-filters > section,
[data-catalogue-layout] .center-hero, [data-catalogue-layout] .series-card,
[data-catalogue-layout] .custom-sort-panel, [data-catalogue-layout] .side-panel > section {
  min-width:0; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius);
}
[data-catalogue-layout] .center-section-header,
[data-catalogue-layout] .center-section-actions {
  display:flex; flex-wrap:wrap; gap:var(--catalogue-gap); align-items:center;
}
[data-catalogue-layout] .center-section-header { justify-content:flex-start; margin-bottom:8px; }
[data-catalogue-layout] .center-section-header h3 { font-size:14px; margin:0; }
[data-catalogue-layout] .center-section-header > small { color:var(--muted); font-size:12px; }
[data-catalogue-layout] .center-section-actions { margin-left:auto; }
[data-catalogue-layout] #coreConditionList { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
[data-catalogue-layout] #coreConditionList .center-condition-item { display:inline-flex; margin:0; }
[data-catalogue-layout] #coreConditionList .center-condition-item > :is(label,button) {
  display:inline-flex; align-items:center; gap:6px; padding:5px 10px; min-height:32px;
  font-size:13px; font-weight:600; border:1px solid var(--border); border-radius:8px;
  color:var(--text); background:var(--surface); cursor:pointer;
}
[data-catalogue-layout] #coreConditionList label:has(input:checked),
[data-catalogue-layout] #coreConditionList button[aria-pressed="true"] {
  background:var(--accent-soft); border-color:var(--accent); color:var(--accent-strong);
}
[data-catalogue-layout] .selected-tags-bar { display:flex; gap:8px; align-items:flex-start; justify-content:space-between; }
[data-catalogue-layout] .selected-tags { min-width:0; flex-wrap:wrap; }
[data-catalogue-layout] .card-toolbar { gap:8px; align-items:center; }
[data-catalogue-layout] .card-list { gap:var(--catalogue-gap); }
[data-catalogue-layout] .series-card-toggle h3 { font-size:16px; margin:0 0 3px; }
[data-catalogue-layout] .table-filter-range { display:flex; gap:4px; }
[data-catalogue-layout] .table-filter-range > input { min-width:0; flex:1; }
[data-catalogue-layout] #tableBody td.cell-selected { background:#d6f3ef; box-shadow:inset 0 0 0 1px #36998d; }
[data-catalogue-layout] .pager { gap:6px; flex-wrap:wrap; }
[data-catalogue-layout] .side-panel h2 { font-size:14px; }
@media (min-width:721px) {
  [data-catalogue-layout] .center-filters > section { padding:9px 12px; margin-bottom:0; }
  [data-catalogue-layout] #centerConditionList { column-width:265px; column-gap:10px; font-size:12px; }
  [data-catalogue-layout] #centerConditionList > .condition-major-group { break-inside:avoid-column; }
  [data-catalogue-layout] #centerConditionList .center-condition-item { font-size:12px; gap:4px; margin:0 4px 4px 0; }
  [data-catalogue-layout] #centerConditionList .center-condition-item > label { padding:3px 6px; min-height:28px; }
  [data-catalogue-layout] #centerConditionList .center-range-inputs input { width:64px; min-height:28px; padding:3px 4px; }
  [data-catalogue-layout] .center-hero { padding:10px 12px; margin:6px 0; }
}
@media (max-width:720px) {
  [data-catalogue-layout] #coreConditionList { padding:0 10px 10px; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
  [data-catalogue-layout] #coreConditionList .center-condition-item > :is(label,button) {
    min-height:44px; width:100%; white-space:normal; text-align:left; padding:5px 7px; overflow-wrap:anywhere;
  }
  [data-catalogue-layout] .center-section-actions { margin-left:0; }
  [data-catalogue-layout] .center-section-actions button { min-height:44px; white-space:normal; }
  [data-catalogue-layout] .mobile-filter-layout { display:grid; grid-template-columns:minmax(82px,27%) minmax(0,1fr); }
  [data-catalogue-layout] .mobile-category-panel[hidden] { display:none; }
  [data-catalogue-layout] .major-category-button { min-height:44px; }
  [data-catalogue-layout] .minor-content-pane { min-width:0; }
  [data-catalogue-layout] .center-filters { order:2; }
  [data-catalogue-layout] .selected-tags-bar { order:3; }
  [data-catalogue-layout] .center-hero { order:4; }
  [data-catalogue-layout] .card-toolbar { order:5; }
  [data-catalogue-layout] .card-list { order:6; }
  [data-catalogue-layout] .center-actions { order:7; }
}
`;
    doc.head.appendChild(sheet);
    shell.dataset.catalogueLayout = 'shared';
  }

  return {
    filterLayout, renderFilterGroups, mountCatalogue,
    groupEvidence, hasConflict, resolveAvailability, uniqueIndex, withinBounds, assessConditions, partitionMatches,
    subsetCounts, populatedFields, countReportedFields, compareByValue, groupRows, sortRows,
    splitEnumList, enumMembers, enumSetKey, matchesEnum, matchesAllChoices,
  };
})();
