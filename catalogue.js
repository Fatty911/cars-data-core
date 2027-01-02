// The release tool embeds this block in each site's existing JavaScript bundle.
const CarsCore = (() => {
  // The hosts supply their labels, units and rules for multiline equipment.
  function textPixels(value) {
    const s = String(value ?? '');
    let width = 0;
    for (let i=0; i<s.length; i++) width += s.charCodeAt(i) <= 255 ? 7.2 : 13;
    return width;
  }

  function quantile(values, q) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a,b)=>a-b);
    const last = sorted.length-1;
    return sorted[last<7 ? last : Math.min(last, Math.max(0, Math.floor(last*q)))];
  }

  function packLines(items, {scale=1, maxCols=2, maxWidth, short, measure=textPixels}) {
    const limit = Math.max(2,Math.min(4,maxCols));
    const budget = maxWidth || [0,0,232,360,460][limit];
    const cost = (cols,px) => Math.ceil(cols*px*scale + 24 + (cols-1)*8);
    let width = 0, cols = 2;
    const lines = [];
    for (let i=0; i<items.length; i++) {
      const group = [items[i]];
      lines.push(group);
      if (!short(items[i])) continue;
      let widest = measure(items[i]);
      while (group.length<limit && i+1<items.length && short(items[i+1])) {
        const next = Math.max(widest,measure(items[i+1]));
        if (cost(group.length+1,next)>budget) break;
        group.push(items[++i]);
        widest = next;
      }
      if (group.length>1) {
        width = Math.max(width,cost(group.length,widest));
        cols = Math.max(cols,group.length);
      }
    }
    return width ? {lines,width,cols} : null;
  }

  function columnSamples(columns, rows, read) {
    const stats = new Map();
    for (const key of columns) {
      const line = [], totals = [], counts = [], formattedSamples = [];
      for (const row of rows) {
        const cell = read(row,key);
        if (cell == null) continue;
        const parts = cell.text.split('\n');
        formattedSamples.push(cell.text);
        let longest = 0, total = 0;
        for (const part of parts) {
          const n = textPixels(part);
          total += n;
          longest = Math.max(longest,n);
        }
        line.push(longest);
        totals.push(total);
        counts.push(Math.max(cell.minLines || 0,parts.length));
      }
      stats.set(key,{
        count:line.length, formattedSamples,
        p50LinePx:quantile(line,.5), p85LinePx:quantile(line,.85),
        p90LinePx:quantile(line,.9), maxLinePx:quantile(line,1),
        p50Items:quantile(counts,.5), p90Items:quantile(counts,.9), maxItems:quantile(counts,1),
        p85TotalPx:quantile(totals,.85), p90TotalPx:quantile(totals,.9)
      });
    }
    return stats;
  }

  function compactColumn(s, spacious=false) {
    if (!s?.count) return false;
    return spacious ?
      s.p90Items>=4 || (s.p50Items>=3 && s.maxItems>=4) || s.maxItems>=6 ||
      s.p85LinePx>=260 || (s.p50LinePx>=200 && s.maxLinePx>=280) :
      s.p90Items>=3 || (s.p50Items>=2 && s.maxItems>=4) ||
      s.p85LinePx>=210 || (s.p50LinePx>=170 && s.maxLinePx>=230);
  }

  function widenColumns(columns, widths, stats, dense, hasGrid, slack, options) {
    const {identity,numeric,smallScale} = options;
    const candidates = [];
    for (const col of columns) {
      const s = stats.get(col);
      if (!s.count) continue;
      const scale = dense.has(col) ? smallScale : 1;
      let extra = 0, weight = 0;
      if (col === identity) {
        extra = Math.min(170,Math.ceil(s.maxLinePx+24)-widths[col]);
        weight = 2;
      } else if (!numeric(col)) {
        if (s.p90Items>=3 || hasGrid[col]) {
          const n = Math.min(4,Math.max(2,Math.ceil(s.p90Items/2)));
          extra = Math.min(440,Math.ceil(n*(Math.min(s.p90LinePx,108)*scale+10)+28))-widths[col];
          weight = Math.max(2,s.p90Items*1.6);
        } else if (Math.max(s.maxLinePx,s.p85TotalPx)*scale+18>widths[col]) {
          extra = Math.min(360,Math.ceil(Math.max(s.p90LinePx,s.p85TotalPx)*scale+24))-widths[col];
          weight = Math.max(1.5,s.p90LinePx*scale/60);
        }
      }
      if (extra>0) candidates.push({col,extra,weight});
    }
    for (let pass=0; pass<3 && slack>=4; pass++) {
      const active = candidates.filter(c=>c.extra>0);
      const total = active.reduce((n,c)=>n+c.weight,0);
      let used = 0;
      for (const c of active) {
        const amount = Math.min(c.extra,Math.floor(slack*c.weight/total));
        widths[c.col] += amount;
        c.extra -= amount;
        used += amount;
      }
      if (!used) break;
      slack -= used;
    }
  }

  function tablePlan(columns, rows, viewport, options) {
    const settings = {sampleSize:120, smallScale:11/13, numeric:()=>false, minWidth:()=>0,
      headerWidth:()=>0, grid:()=>null, ...options};
    const {identity,smallScale,numeric,read,headerWidth,grid,minWidth} = settings;
    const sample = rows.slice(0,settings.sampleSize);
    const stats = columnSamples(columns,sample,read);
    const anchor = columns.includes(identity) ? identity : columns[0];
    const sum = widths => columns.reduce((s,k)=>s+widths[k],0);
    function size(relax) {
      const widths = Object.create(null), hasGrid = Object.create(null), denseColumns = new Set();
      for (const key of columns) {
        const s = stats.get(key);
        const dense = key !== anchor && !numeric(key) && compactColumn(s,relax);
        if (dense) denseColumns.add(key);
        const scale = dense ? smallScale : 1;
        const measured = [];
        for (const text of s.formattedSamples) {
          const layout = grid(key,text,scale);
          if (layout) measured.push(layout.width);
        }
        if (measured.length) hasGrid[key] = true;
        const multi = quantile(measured,.9);
        const cap = Math.max(multi,key===identity ? 250 : dense ? 168 : 185);
        const preferred = Math.max(headerWidth(key),multi,s.count ? s.p90LinePx*scale+(dense ? 18 : 14) : 0);
        widths[key] = Math.max(minWidth(key),numeric(key) ? 50 : 52,Math.min(cap,Math.ceil(preferred)));
      }
      return {widths,hasGrid,denseColumns};
    }
    let result = size(false);
    const spacious = viewport>720 && columns.length>0 && sum(result.widths)<viewport-8;
    if (spacious) {
      const relaxed = size(true);
      if (sum(relaxed.widths)<=viewport) result=relaxed;
      const slack = viewport-sum(result.widths)-Math.max(24,columns.length*4);
      if (slack>8) widenColumns(columns,result.widths,stats,result.denseColumns,result.hasGrid,slack,settings);
    }
    const gridCols = Object.create(null);
    for (const key of columns) {
      const width = result.widths[key];
      gridCols[key] = viewport>0 && viewport<=720 ? 2 : width>=360 ? 4 : width>=270 ? 3 : 2;
    }
    const titleWidth = result.widths[identity];
    const heights = sample.map(row=>{
      const text = titleWidth && read(row,identity)?.text;
      const lines = text ? Math.ceil(textPixels(text)/Math.max(80,titleWidth-16)) : 1;
      return Math.max(32,lines*18.5);
    });
    const typical = heights.length ? quantile(heights,.75) : 38;
    const density = result.denseColumns.size/Math.max(1,columns.length-(titleWidth ? 1 : 0));
    const [lo,hi,margin] = spacious ? [78,108,46] : density>=.45 ? [66,82,26] : [58,70,20];
    const scrollCapPx = Math.max(lo,Math.min(hi,Math.round(typical+margin)));
    return {...result,gridCols,scrollCapPx,scrollCapMobilePx:Math.max(72,scrollCapPx+12),
      spacious,fitContent:spacious && sum(result.widths)<=viewport,viewportWidth:viewport};
  }

  function setCellWidth(cell,width) {
    if (!cell?.style || !width) return;
    cell.style.width = cell.style.minWidth = cell.style.maxWidth = width+'px';
  }

  function fitScrollBoxes(body, start=0, reset=false) {
    if (!body?.children || typeof body.getBoundingClientRect!=='function') return;
    const boxes = [], updates = [];
    for (let i=Math.max(0,start || 0); i<body.children.length; i++) {
      const row = body.children[i];
      if (!row?.querySelectorAll) continue;
      for (const box of row.querySelectorAll('.dense-cell-scroll')) {
        if (reset && box.style?.maxHeight) box.style.maxHeight='';
        boxes.push(box);
      }
    }
    // Separate reads from writes to avoid a layout pass per table cell.
    for (const box of boxes) {
      const td = box.parentNode;
      if (!td?.getBoundingClientRect || !box.getBoundingClientRect || box.scrollHeight<=box.clientHeight+1) continue;
      const outer = td.getBoundingClientRect(), inner = box.getBoundingClientRect();
      const pad = td.classList?.contains('col-dense-value') ? 5 : 6;
      const top = Number.isFinite(inner.top) && Number.isFinite(outer.top) ?
        Math.max(0,Math.ceil(inner.top-outer.top)) : pad-1;
      const height = Math.floor(outer.height-top-pad-(td.dataset?.fieldSource ? 15 : 0));
      if (height>inner.height+2) updates.push([box,height]);
    }
    for (const [box,height] of updates) box.style.maxHeight=height+'px';
  }

  function filterPriority(order, common, keysOf) {
    const ranks = new Map();
    for (const [tier,roles] of [order,common].entries()) {
      roles.forEach((role,index)=>{
        for (const key of keysOf(role)) {
          if (!ranks.has(key)) ranks.set(key,{role,index,tier});
        }
      });
    }
    return ranks;
  }

  function enforceRequired(filters, required, ruleFor) {
    const result = {...filters};
    for (const key of required) result[key] = ruleFor(key);
    return result;
  }

  // Use one set per view for restoration, bulk removal and newly created controls.
  function requiredFilterControls(required, {ruleFor, title}) {
    const keys = new Set(required);
    const isRequired = key => keys.has(key);
    function relax(filters, requested) {
      const drop = new Set(requested);
      const entries = Object.entries(filters);
      const kept = entries.filter(([key]) => isRequired(key) || !drop.has(key));
      // Preserve identity so a blocked removal need not create an undo entry.
      return kept.length === entries.length ? filters : Object.fromEntries(kept);
    }
    function lock(input, key) {
      if (!isRequired(key)) return false;
      input.disabled = true;
      if (input.type === 'checkbox') input.checked = true;
      if (title) {
        input.title = title(key, true);
        if (input.type !== 'checkbox') input.setAttribute('aria-label', input.title);
      }
      return true;
    }
    function tag(doc, key, caption, remove) {
      const fixed = isRequired(key);
      const node = doc.createElement(fixed ? 'span' : 'button');
      if (fixed) {
        node.className = 'required-filter';
      } else {
        node.type = 'button';
        node.addEventListener('click', () => remove(key));
      }
      if (title) node.title = title(key, fixed);
      caption(node, key, fixed);
      return node;
    }
    return { isRequired, enforce: filters => enforceRequired(filters, keys, ruleFor), relax, lock, tag };
  }

  function mergeSaved(existing, incoming, keyOf) {
    const merged = Array.from(existing), seen = new Set(merged.map(keyOf));
    for (const item of incoming) {
      const id = keyOf(item);
      if (!seen.has(id)) {
        seen.add(id);
        merged.push(item);
      }
    }
    return merged;
  }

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

  // Resolve one comparison scope using OEM + media-source precedence:
  // 1. OEM + >=1 agreeing named media site -> 'oem_media' (highest priority)
  // 2. OEM only (no media readings) -> 'oem_only'
  // 3. OEM vs exactly 1 disagreeing media site -> 'oem_override'
  // 4. No OEM, 1 media site -> 'single_media' (keeps singleSource label)
  // 5. No OEM, >=2 media sites all agreeing -> 'multi_media'
  // 6. No OEM, >=2 media sites disagreeing -> 'conflict'
  // 7. OEM vs >=2 media sites (none agreeing with OEM) -> 'conflict'
  const PS_PER_KW = 1.359621617;
  const HP_PER_KW = 1.34102209;

  function parseExactDecimal(value) {
    if (typeof value === 'boolean' || value == null) return null;
    const text = typeof value === 'number'
      ? (Number.isFinite(value) ? String(value) : '')
      : String(value).trim();
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
    if (!match) return null;
    const frac = match[3] ? match[3].length : 0;
    const intVal = BigInt((match[1] || '') + match[2] + (match[3] || ''));
    return { intVal, frac };
  }

  // Exact coarser-precision rounding refinement using scaled BigInt decimals
  // (avoids IEEE-754 boundary errors like 66.5 - 66.45). A tight maxRelative
  // guard prevents false matches when JSON strips trailing ".0" from small metrics.
  function precisionRefines(coarse, fine, { maxRelative = 0.01 } = {}) {
    const pc = parseExactDecimal(coarse), pf = parseExactDecimal(fine);
    if (!pc || !pf) return false;
    const scale = Math.max(pc.frac, pf.frac);
    const sc = pc.intVal * (10n ** BigInt(scale - pc.frac));
    const sf = pf.intVal * (10n ** BigInt(scale - pf.frac));
    if (sf === sc) return pf.frac > pc.frac;
    if (pf.frac <= pc.frac) return false;
    const diff = sf > sc ? sf - sc : sc - sf;
    const halfStep = 5n * (10n ** BigInt(scale - pc.frac - 1));
    if (diff > halfStep) return false;
    const absC = sc < 0n ? -sc : sc, absF = sf < 0n ? -sf : sf;
    const denom = absF > absC ? absF : absC;
    if (denom === 0n) return false;
    return Number(diff) / Number(denom) <= maxRelative;
  }

  function normalizeRangeSpacing(value) {
    if (typeof value !== 'string') return value;
    return value.normalize('NFKC').trim()
      .replace(/(?<=\d)\s*([-~～])\s*(?=\d)/g, '$1')
      .replace(/\s+/g, ' ');
  }

  function normalizeTransmission(value) {
    if (typeof value !== 'string') return value;
    const text = value.normalize('NFKC').trim();
    if (!text) return text;
    let m = /^(AT|MT|DCT|AMT|CVT)\s*([1-9]\d?)$/i.exec(text);
    if (m) return m[2] + m[1].toUpperCase();
    m = /^([1-9]\d?)\s*(?:-?\s*speed)?\s*(auto(?:matic)?|at|dct|dual[\s-]*clutch|mt|manual|amt|reduction|fixed[\s-]*gear|direct[\s-]*drive)$/i.exec(text);
    if (m) {
      const gears = m[1], kind = m[2].toLowerCase();
      if (kind.startsWith('auto') || kind === 'at') return gears === '1' ? '1-speed' : gears + 'AT';
      if (kind.includes('dct') || kind.includes('dual')) return gears + 'DCT';
      if (kind.startsWith('man') || kind === 'mt') return gears + 'MT';
      if (kind === 'amt') return gears + 'AMT';
      return gears === '1' ? '1-speed' : gears + '-speed';
    }
    if (/^single[\s-]*speed(?:\s+(?:auto(?:matic)?|reduction|direct[\s-]*drive))?$/i.test(text)) return '1-speed';
    if (/^e[\s-]*cvt$/i.test(text)) return 'E-CVT';
    if (/^cvt$/i.test(text)) return 'CVT';
    return text.replace(/\s+/g, ' ');
  }

  function transmissionRefines(general, specific) {
    if (typeof general !== 'string' || typeof specific !== 'string') return false;
    const cg = normalizeTransmission(general), cs = normalizeTransmission(specific);
    if (cg.toLowerCase() === cs.toLowerCase()) return false;
    const gl = cg.toLowerCase();
    if (gl === 'automatic' || gl === 'auto') {
      return /^(?:[2-9]\d?(?:AT|DCT|AMT)|1-speed|E-CVT|CVT|S[\s-]*tronic|DSG|PDK|Tiptronic|Steptronic|Geartronic)$/i.test(cs);
    }
    if (gl === 'manual') return /^[1-9]\d?MT$/i.test(cs);
    if (gl === 'dct' || gl === 'dual-clutch' || gl === 'dual clutch') return /^[1-9]\d?DCT$/i.test(cs);
    return false;
  }

  function sameHorsepowerUnit(first, second) {
    const pa = parseExactDecimal(first), pb = parseExactDecimal(second);
    if (!pa || !pb) return false;
    const a = Number(first), b = Number(second);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (a === b) return true;
    const hi = Math.max(a, b), lo = Math.min(a, b);
    if (lo <= 0) return false;
    const kwPs = Math.round(hi / PS_PER_KW);
    const kwHp = Math.round(lo / HP_PER_KW);
    return kwPs > 0 && kwPs === kwHp &&
      Math.abs(hi - kwPs * PS_PER_KW) <= 0.6 &&
      Math.abs(lo - kwHp * HP_PER_KW) <= 0.6;
  }

  function applyRefinements(entries, refines) {
    if (!refines || entries.length < 2) return entries;
    const nonLegacyKeys = Array.from(new Set(entries.filter(e => !e.legacy).map(e => e.key)));
    const pool = nonLegacyKeys.length ? nonLegacyKeys : Array.from(new Set(entries.map(e => e.key)));
    if (pool.length < 2) return entries;
    const maximals = pool.filter(k => !pool.some(other => other !== k && refines(k, other)));
    if (!maximals.length) return entries;
    const mapping = new Map();
    for (const k of new Set(entries.map(e => e.key))) {
      if (maximals.includes(k)) continue;
      const targets = maximals.filter(m => refines(k, m));
      if (targets.length === 1) mapping.set(k, targets[0]);
    }
    if (!mapping.size) return entries;
    return entries.map(e => mapping.has(e.key) ? {...e, key: mapping.get(e.key)} : e);
  }

  function resolveScopeEvidence(facts, { identity, source, isOem, isLegacy, refines }) {
    const rawEntries = [];
    for (const fact of facts) {
      const key = identity(fact);
      const rawSource = source ? source(fact) : fact?.source;
      const named = rawSource != null && String(rawSource).trim() !== '';
      const oem = Boolean(isOem(fact));
      const legacy = oem ? false : Boolean(isLegacy?.(fact));
      rawEntries.push({fact, key, rawSource, named, oem, legacy});
    }
    const base = {
      resolved: false, key: null, winning: [], rejected: [],
      oemSources: [], mediaSources: [], dissentingMedia: [], singleSource: null,
    };
    if (!rawEntries.length) return {...base, status: 'missing'};
    const entries = applyRefinements(rawEntries, refines);

    const oemKeys = new Set(), oemSources = [], oemSeen = new Set();
    const mediaBySource = new Map(), unnamedMedia = [], legacyFacts = [];
    let oemCount = 0;
    for (const entry of entries) {
      if (entry.oem) {
        oemCount++;
        oemKeys.add(entry.key);
        if (entry.named && !oemSeen.has(entry.rawSource)) {
          oemSeen.add(entry.rawSource);
          oemSources.push(entry.rawSource);
        }
      } else if (entry.legacy) {
        legacyFacts.push(entry);
      } else if (entry.named) {
        if (!mediaBySource.has(entry.rawSource)) mediaBySource.set(entry.rawSource, {keys: [], keySet: new Set(), facts: []});
        const bucket = mediaBySource.get(entry.rawSource);
        if (!bucket.keySet.has(entry.key)) {
          bucket.keySet.add(entry.key);
          bucket.keys.push(entry.key);
        }
        bucket.facts.push(entry);
      } else {
        unnamedMedia.push(entry);
      }
    }
    const resultBase = {...base, oemSources};
    if (oemCount) {
      if (oemKeys.size > 1) return {...resultBase, status: 'conflict'};
      const [oemKey] = oemKeys;
      const agreeingMedia = [], dissentingMedia = [];
      for (const [name, bucket] of mediaBySource) {
        if (bucket.keys.length === 1 && bucket.keys[0] === oemKey) agreeingMedia.push(name);
        else dissentingMedia.push(name);
      }
      const agreeingSet = new Set(agreeingMedia);
      const unnamedAllAgree = unnamedMedia.every(item => item.key === oemKey);
      const winning = [], rejected = [];
      for (const item of entries) {
        if (item.oem) winning.push(item.fact);
        else if (!item.legacy && item.named && agreeingSet.has(item.rawSource)) winning.push(item.fact);
        else if (!item.legacy && !item.named && item.key === oemKey) winning.push(item.fact);
        else if (item.legacy && item.key === oemKey) winning.push(item.fact);
        else rejected.push(item.fact);
      }
      if (agreeingMedia.length >= 1) {
        return {
          ...resultBase, status: 'oem_media', resolved: true, key: oemKey,
          winning, rejected, mediaSources: agreeingMedia, dissentingMedia,
        };
      }
      if (mediaBySource.size === 0 && unnamedAllAgree) {
        return {
          ...resultBase, status: 'oem_only', resolved: true, key: oemKey,
          winning, rejected, mediaSources: [], dissentingMedia: [],
        };
      }
      if (mediaBySource.size === 1 && unnamedAllAgree) {
        return {
          ...resultBase, status: 'oem_override', resolved: true, key: oemKey,
          winning, rejected, mediaSources: [], dissentingMedia,
        };
      }
      return {...resultBase, status: 'conflict', dissentingMedia};
    }

    const mediaSources = Array.from(mediaBySource.keys());
    if (mediaBySource.size >= 2 && unnamedMedia.length === 0) {
      const buckets = Array.from(mediaBySource.values());
      const firstSet = buckets[0].keySet;
      const allSameSet = buckets.every(b =>
        b.keySet.size === firstSet.size && b.keys.every(k => firstSet.has(k)));
      if (allSameSet) {
        const winning = entries.filter(e => !e.legacy || firstSet.has(e.key)).map(e => e.fact);
        const rejected = entries.filter(e => e.legacy && !firstSet.has(e.key)).map(e => e.fact);
        const resolvedKey = buckets[0].keys.length === 1 ? buckets[0].keys[0] : buckets[0].keys.slice();
        return {
          ...resultBase, status: 'multi_media', resolved: true, key: resolvedKey,
          winning, rejected, mediaSources,
        };
      }
      const cleanKeys = buckets.filter(b => b.keys.length === 1).map(b => b.keys[0]);
      const noisyBuckets = buckets.filter(b => b.keys.length > 1);
      if (cleanKeys.length >= 2 && new Set(cleanKeys).size === 1 && noisyBuckets.length) {
        const consensus = cleanKeys[0];
        if (noisyBuckets.every(b => b.keySet.has(consensus))) {
          const winning = entries.filter(e => e.key === consensus).map(e => e.fact);
          const rejected = entries.filter(e => e.key !== consensus).map(e => e.fact);
          return {
            ...resultBase, status: 'multi_media', resolved: true, key: consensus,
            winning, rejected, mediaSources,
          };
        }
      }
    }

    const allKeys = new Set();
    for (const bucket of mediaBySource.values()) for (const k of bucket.keys) allKeys.add(k);
    for (const item of unnamedMedia) allKeys.add(item.key);
    for (const item of legacyFacts) allKeys.add(item.key);
    if (allKeys.size > 1) return {...resultBase, status: 'conflict'};
    const [onlyKey] = allKeys;
    if (mediaSources.length >= 2) {
      return {
        ...resultBase, status: 'multi_media', resolved: true, key: onlyKey,
        winning: Array.from(facts), mediaSources,
      };
    }
    return {
      ...resultBase, status: 'single_media', resolved: true, key: onlyKey,
      winning: Array.from(facts), mediaSources,
      singleSource: mediaSources.length === 1 ? mediaSources[0] : null,
    };
  }

  function resolveEvidence(facts, {
    identity, scope = () => 'default', source = f => f?.source,
    isOem = () => false, isLegacy, refines,
  } = {}) {
    const list = Array.from(facts || []);
    if (!list.length) {
      return {
        status: 'missing', resolved: false, key: null, winning: [], rejected: [],
        oemSources: [], mediaSources: [], dissentingMedia: [], singleSource: null,
      };
    }
    const scoped = new Map();
    for (const fact of list) {
      const ctx = scope(fact);
      if (!scoped.has(ctx)) scoped.set(ctx, []);
      scoped.get(ctx).push(fact);
    }
    if (scoped.size === 1 && !scoped.has('')) {
      return resolveScopeEvidence(list, { identity, source, isOem, isLegacy, refines });
    }
    const byScope = new Map();
    let hasScopeConflict = false;
    for (const [ctx, group] of scoped) {
      const result = resolveScopeEvidence(group, { identity, source, isOem, isLegacy, refines });
      byScope.set(ctx, result);
      if (ctx !== '' && result.status === 'conflict') hasScopeConflict = true;
    }
    const emptyGroup = scoped.get('');
    const emptyConflict = emptyGroup ? new Set(emptyGroup.map(identity)).size > 1 : false;
    const status = emptyConflict ? 'pending' : hasScopeConflict ? 'conflict' : 'pending';
    return {
      status, resolved: false, key: null, winning: [], rejected: [],
      oemSources: [], mediaSources: [], dissentingMedia: [], singleSource: null, byScope,
    };
  }

  // Sites decide which documents, dates, units and fields qualify.
  function evidenceVerdict(facts, { identity, scope, source, isOem, isLegacy, refines }) {
    if (!isOem && !isLegacy && !refines && facts.length < 2) return '';
    if (!facts.length) return '';
    const res = resolveEvidence(facts, {
      identity, scope, source, isOem: isOem || (() => false), isLegacy, refines,
    });
    if (res.status === 'oem_media' || res.status === 'multi_media') return 'agreed';
    if (res.status === 'oem_only' || res.status === 'oem_override') return 'oem';
    if (res.status === 'conflict' || res.status === 'pending') return res.status;
    return '';
  }

  function reportsByField(reports, fieldsOf, eligible) {
    const groups = new Map();
    for (const report of reports) {
      const fields = fieldsOf(report);
      for (const key of Object.keys(fields)) {
        if (!eligible(key, fields[key], report)) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(report);
      }
    }
    return groups;
  }

  function dateInInterval(value, first, last) {
    const day = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
    return day(value) && day(first) && day(last) && first <= value && value <= last;
  }

  // Each comparable field has one outcome. An absent value and a difference
  // require separate treatment, even when the difference is unresolved.
  function readingOutcome({missing, equal, comparable, allowFill}) {
    if (missing) return allowFill ? 'filled' : '';
    if (equal) return 'matched';
    return comparable ? 'differences' : '';
  }

  function countOutcomes(items, outcome) {
    const counts = {matched:0, filled:0, differences:0};
    for (const item of items) {
      const key = outcome(item);
      if (Object.hasOwn(counts, key)) counts[key]++;
    }
    return counts;
  }

  // A record holds a digest, an ordered column identity list and aligned rows.
  // A scalar denotes an identical value in every column. Missing cells remain
  // in place and repeated labels are allowed.
  function validSheet(record, digest, identities, {maxRows=1600, maxLabel=160, maxValue=600} = {}) {
    if (!Array.isArray(record) || record.length !== 3 || record[0] !== digest ||
        !/^[a-f0-9]{64}$/.test(digest) || !Array.isArray(record[1]) || !Array.isArray(record[2]) ||
        !identities.length || record[1].length !== identities.length || record[2].length > maxRows) return false;
    for (let i=0; i<identities.length; i++) {
      const a = identities[i], b = record[1][i];
      if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length ||
          !a.every((key,j) => key === b[j])) return false;
    }
    const valid = (value,limit) => typeof value === 'string' && value.length <= limit &&
      !/[<>\x00-\x1f]|:\/\//.test(value);
    return record[2].every(pair => Array.isArray(pair) && pair.length === 2 &&
      valid(pair[0],maxLabel) && !!pair[0] && (Array.isArray(pair[1]) ?
        pair[1].length === identities.length && pair[1].every(v=>valid(v,maxValue)) : valid(pair[1],maxValue)));
  }

  function sheetColumn(lines, index) {
    return lines.map(([name,cells])=>[name,Array.isArray(cells) ? cells[index] : cells]).filter(x=>x[1]);
  }

  // Verify the exact bytes before decoding UTF-8. The host owns the manifest,
  // permitted paths and localized diagnostics. No partial rows escape.
  async function verifyAsset(bytes, size, digest, subtle, errors={}) {
    if (!Number.isSafeInteger(size) || size<0 || bytes.byteLength!==size)
      throw Error(errors.size || 'Asset size mismatch');
    if (!subtle || typeof subtle.digest!=='function')
      throw Error(errors.crypto || 'WebCrypto unavailable');
    if (typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest))
      throw Error(errors.checksum || 'Invalid checksum');
    const hash=await subtle.digest('SHA-256',bytes);
    const actual=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    if (actual!==digest) throw Error(errors.checksum || 'Asset checksum mismatch');
  }

  async function verifiedParts(parts, expected, {subtle, pathAllowed, read, errors={}}) {
    if (!Array.isArray(parts) || !parts.length || !Number.isSafeInteger(expected) || expected<0)
      throw Error(errors.manifest || 'Invalid manifest');
    if (!subtle?.digest) throw Error(errors.crypto || 'WebCrypto unavailable');
    const paths=new Set();
    let total=0;
    for (const part of parts) {
      if (!part || typeof part.path!=='string' || !pathAllowed(part.path) || paths.has(part.path) ||
          typeof part.sha256!=='string' || !/^[a-f0-9]{64}$/.test(part.sha256) ||
          !Number.isSafeInteger(part.size) || part.size<0 ||
          !Number.isSafeInteger(part.rowCount) || part.rowCount<0)
        throw Error(errors.descriptor || 'Invalid asset descriptor');
      total+=part.rowCount;
      paths.add(part.path);
    }
    if (total!==expected) throw Error(errors.total || 'Incorrect manifest row count');
    const results=new Array(parts.length);
    let next=0, failed=false;
    async function worker() {
      try {
        while (!failed && next<parts.length) {
          const index=next++, part=parts[index];
          const response=await read(part.path);
          if (!response.ok) throw Error('HTTP '+response.status+' '+part.path);
          const raw=await response.arrayBuffer();
          await verifyAsset(raw,part.size,part.sha256,subtle,errors.asset?.(part.path));
          const records=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
          if (!Array.isArray(records) || records.length!==part.rowCount)
            throw Error((errors.rows || 'Incorrect part row count: ')+part.path);
          results[index]=records;
        }
      } catch (err) {
        failed=true;
        throw err;
      }
    }
    await Promise.all(Array.from({length:Math.min(parts.length,4)},worker));
    const rows=results.flat();
    if (rows.length!==expected) throw Error(errors.total || 'Incorrect total row count');
    return rows;
  }

  async function verifiedRanges(first, {size, digest, subtle, blockSize, maxBytes, read}) {
    if (!Number.isSafeInteger(size) || size<1 || !Number.isSafeInteger(maxBytes) || size>maxBytes ||
        !Number.isSafeInteger(blockSize) || blockSize<1) throw Error('Invalid catalogue size');
    const data=new Uint8Array(size);
    let response=first;
    for (let start=0;start<size;) {
      const part=response.status===206;
      const end=part ? Math.min(size,start+blockSize) : size;
      if (part && response.headers.get('Content-Range')!=='bytes '+start+'-'+(end-1)+'/'+size)
        throw Error('Incorrect catalogue range');
      if (!part && (response.status!==200 || start!==0)) throw Error('Incomplete catalogue');
      const raw=new Uint8Array(await response.arrayBuffer());
      if (raw.length!==end-start) throw Error('Catalogue size mismatch');
      data.set(raw,start);
      start=end;
      if (start<size) response=await read(start);
    }
    await verifyAsset(data,size,digest,subtle);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
  }

  async function decodeSheets(packed, verify, {maxEncoded=2000000, maxBytes=16*1024*1024} = {}) {
    if (!packed || typeof packed.gzip !== 'string' || packed.gzip.length > maxEncoded ||
        !/^[a-f0-9]{64}$/.test(packed.sha256)) throw Error('Invalid specification archive');
    const bytes = Uint8Array.from(atob(packed.gzip), c=>c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const piece = await reader.read();
      if (piece.done) break;
      size += piece.value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw Error('Specification archive exceeds limit');
      }
      chunks.push(piece.value);
    }
    const raw = await new Blob(chunks).arrayBuffer();
    if (await verify(raw,size,packed.sha256) !== true) throw Error('Invalid specification digest');
    const sheets = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    if (!sheets || typeof sheets !== 'object' || Array.isArray(sheets)) throw Error('Invalid specification sheets');
    return sheets;
  }

  // Direct links have already been qualified by the consumer. For inferred
  // links, reject reuse across incompatible scopes even when a competing row
  // itself matched multiple candidate columns.
  function bindColumns(rows, {direct, candidates, scope, preferred}) {
    const pairs = [], owners = new Map(), confirmed = new Set();
    for (const row of rows) {
      const explicit = direct(row);
      if (explicit) {
        if (!owners.has(explicit)) owners.set(explicit,new Set());
        owners.get(explicit).add(scope(row));
        const pair = [row,explicit];
        confirmed.add(pair);
        pairs.push(pair);
        continue;
      }
      let choices = candidates(row);
      const dated = choices.filter(preferred);
      if (dated.length) choices = dated;
      for (const column of choices) {
        if (!owners.has(column)) owners.set(column,new Set());
        owners.get(column).add(scope(row));
      }
      if (choices.length === 1) pairs.push([row,choices[0]]);
    }
    return pairs.filter(pair => confirmed.has(pair) || owners.get(pair[1]).size === 1);
  }

  // Preserve every report for auditing, but show each comparable reading
  // once. Different conditions (price bases, test cycles, etc.) never mix.
  function detailReadings(reports, {identity, scope, source, isOem, isLegacy, refines}) {
    const facts = Array.from(reports);
    const values = [], buckets = new Map();
    for (const fact of facts) {
      const context = scope(fact), value = identity(fact);
      if (!buckets.has(context)) buckets.set(context, new Map());
      const group = buckets.get(context);
      if (!group.has(value)) {
        const entry = {first:fact, reports:[]};
        group.set(value, entry);
        values.push(entry);
      }
      group.get(value).reports.push(fact);
    }
    const resolution = resolveEvidence(facts, {identity, scope, source, isOem: isOem || (() => false), isLegacy, refines});
    const verdict = evidenceVerdict(facts, {identity, scope, source, isOem, isLegacy, refines});
    return {values, verdict, warning:verdict === 'conflict' || verdict === 'pending' ? verdict : '', resolution};
  }

  // Verification history belongs to the data, not the discrepancy list.
  // Consumers translate their own status vocabulary before this boundary.
  function reviewIssues(records, outcome = record => record.outcome) {
    const issues = [];
    for (const record of records) {
      const status = outcome(record);
      if (status === 'conflict' || status === 'differences') issues.push(record);
    }
    return issues;
  }

  function nodeWithClass(doc, tag, name) {
    const node = doc.createElement(tag);
    node.className = name;
    return node;
  }

  function lazyDetails(doc, name, summary, build) {
    const container = nodeWithClass(doc, 'details', name);
    container.appendChild(summary);
    let built = false;
    container.addEventListener('toggle', () => {
      if (built || !container.open) return;
      built = true;
      build(container);
    });
    return container;
  }

  // Work with nodes prepared by the adapter so localization, validated
  // links and rich text never pass through HTML interpolation.
  function issueBlock(doc, title, lines) {
    const block = nodeWithClass(doc, 'div', 'fact-evidence');
    const label = doc.createElement('b');
    label.textContent = title;
    block.appendChild(label);
    for (const line of lines) {
      if (typeof line === 'string') {
        const text = doc.createElement('div');
        text.textContent = line;
        block.appendChild(text);
      } else if (line) block.appendChild(line);
    }
    return block;
  }

  function variantDetails(doc, {summary, records, outcome, describeCount, renderIssue, sources, extra}) {
    const issues = reviewIssues(records, outcome);
    if (issues.length) {
      const badge = nodeWithClass(doc, 'small', 'sku-audit');
      badge.textContent = describeCount(issues.length);
      summary.appendChild(badge);
    }
    return lazyDetails(doc, 'sku-details', summary, container => {
      for (const record of issues) container.appendChild(renderIssue(record));
      const list = nodeWithClass(doc, 'ul', 'sku-source-links');
      let hasLinks = false;
      for (const link of sources()) {
        const item = doc.createElement('li');
        item.appendChild(link);
        list.appendChild(item);
        hasLinks = true;
      }
      if (hasLinks) container.appendChild(list);
      if (extra) extra(container);
    });
  }

  function variantRow(doc, title, content) {
    const row = nodeWithClass(doc, 'div', 'series-model-row');
    if (title) row.appendChild(title);
    for (const node of content) row.appendChild(node);
    return row;
  }

  // Render the variants once, on first expansion. Keep the button and
  // focus intact while switching the accessible expanded state.
  function seriesCard(doc, {id, key, title, count, meta, expanded, describe, rows, onChange}) {
    const card = nodeWithClass(doc, 'article', 'series-card');
    const toggle = nodeWithClass(doc, 'button', 'series-card-toggle');
    toggle.type = 'button';
    toggle.dataset.seriesKey = key;
    toggle.setAttribute('aria-controls', id);
    const indicator = nodeWithClass(doc, 'span', 'series-expand-indicator');
    indicator.setAttribute('aria-hidden', 'true');
    count.className = 'series-match-count';
    for (const node of [title, count, indicator]) toggle.appendChild(node);
    const list = nodeWithClass(doc, 'div', 'series-model-list');
    list.id = id;
    card.appendChild(toggle);
    card.appendChild(meta);
    card.appendChild(list);
    let built = false;
    function disclose(open) {
      toggle.setAttribute('aria-expanded', String(open));
      indicator.textContent = describe(open);
      list.hidden = !open;
      if (open && !built) {
        built = true;
        for (const row of rows()) list.appendChild(row);
      }
    }
    toggle.addEventListener('click', () => {
      const open = list.hidden;
      disclose(open);
      onChange(open);
    });
    disclose(!!expanded);
    return card;
  }

  // Merge brand and series/model title without duplicating a brand prefix.
  function seriesTitle(brand, name, {
    aliases = [],
    normalize = s => String(s ?? '').normalize('NFKC').trim().toLowerCase().replace(/[\s·・\-_/]+/g, ''),
    separator = ' ',
  } = {}) {
    const cleanBrand = String(brand ?? '').trim();
    const cleanName = String(name ?? '').trim();
    const validBrand = cleanBrand && cleanBrand !== '-';
    const validName = cleanName && cleanName !== '-';
    if (!validBrand) return validName ? cleanName : '';
    if (!validName) return cleanBrand;
    const normName = normalize(cleanName);
    const candidates = [cleanBrand, ...aliases].map(normalize).filter(Boolean);
    if (normName && candidates.some(prefix => normName.startsWith(prefix))) return cleanName;
    return cleanBrand + separator + cleanName;
  }

  // Format numeric observations across a series: one value when every SKU
  // matches, or a min-max span when SKUs differ. Empty when no valid readings.
  function seriesRangeText(readings, {
    format = n => String(n),
    unit = '',
    rangeSeparator = '-',
    accept = Number.isFinite,
  } = {}) {
    let min = Infinity, max = -Infinity, found = false;
    for (const raw of readings || []) {
      if (raw == null || raw === '' || typeof raw === 'boolean') continue;
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(n) || !accept(n)) continue;
      if (n < min) min = n;
      if (n > max) max = n;
      found = true;
    }
    if (!found) return '';
    const low = String(format(min)), high = String(format(max));
    return low === high ? low + unit : low + rangeSeparator + high + unit;
  }

  // Build SPU summary chips across variants, omitting attributes absent on all SKUs.
  function seriesSummary(rows, specs) {
    const list = Array.from(rows || []);
    const result = [];
    for (const spec of specs || []) {
      const {
        key, label = key, kind = 'numeric', read,
        format, unit = '', rangeSeparator = '-', enumSeparator = '/', accept,
      } = spec;
      const collected = [];
      for (const row of list) {
        const value = read(row);
        if (value == null) continue;
        if (Array.isArray(value) || (typeof value !== 'string' && typeof value[Symbol.iterator] === 'function')) {
          for (const item of value) collected.push(item);
        } else {
          collected.push(value);
        }
      }
      let text = '';
      if (kind === 'numeric') {
        text = seriesRangeText(collected, { format, unit, rangeSeparator, accept });
      } else {
        const seen = new Set(), items = [];
        for (const item of collected) {
          const s = String(item ?? '').trim();
          if (!s || s === '-' || seen.has(s)) continue;
          seen.add(s);
          items.push(s);
        }
        text = items.join(enumSeparator);
      }
      if (text) result.push({ key, label, text });
    }
    return result;
  }

  function specificationDetails(doc, entries, {caption, label, placeholder, normalize, header=[]}) {
    const summary = doc.createElement('summary');
    summary.textContent = caption;
    const container = lazyDetails(doc, 'maker-table', summary, () => {
      const search = doc.createElement('input'), listing = doc.createElement('dl');
      search.type = 'search';
      search.setAttribute('aria-label',label);
      search.placeholder = placeholder;
      const lines = entries.map(([name,value])=>{
        const term = doc.createElement('dt'), result = doc.createElement('dd');
        term.textContent = name;
        result.textContent = value;
        listing.appendChild(term);
        listing.appendChild(result);
        return [term,result,normalize(name+' '+value)];
      });
      search.addEventListener('input',()=>{
        const target = normalize(search.value);
        for (const [term,result,text] of lines) term.hidden = result.hidden = !text.includes(target);
      });
      container.appendChild(search);
      container.appendChild(listing);
    });
    for (const node of header) container.appendChild(node);
    return container;
  }

  function validReadingKey(key) {
    return Number.isFinite(key) || (typeof key === 'string' && key.trim() !== '');
  }

  // Adapters select eligible facts for one identity, field and scope. Omit
  // held for a gap, or pass every normalized reading of an existing cell.
  function agreedReading(reports, keyOf, held) {
    const facts = [];
    let value;
    for (const report of reports) {
      const key = keyOf(report);
      if (!validReadingKey(key)) return null;
      if (facts.length && key !== value) return null;
      value = key;
      facts.push(report);
    }
    if (!facts.length) return null;
    if (held !== undefined) {
      if (!Array.isArray(held) || !held.length) return null;
      for (const prior of held) if (prior !== value) return null;
    }
    return {value, facts};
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

  // Use all comparable observations in the dataset, not the filtered subset.
  // Choose the finest precision represented by at least 2% of the readings.
  function representativeStep(rows, valuesOf) {
    let total = 0;
    const counts = new Map();
    for (const row of rows) {
      const readings = valuesOf(row);
      if (!readings) continue;
      for (const n of readings) {
        if (!Number.isFinite(n)) continue;
        const [mantissa, exponent = '0'] = String(n).split('e');
        const digits = Math.max(0, (mantissa.split('.')[1] || '').length - Number(exponent));
        counts.set(digits, (counts.get(digits) || 0) + 1);
        total++;
      }
    }
    if (!total) return 'any';
    let precision = -1;
    for (const [digits, count] of counts) {
      if (count * 50 >= total) precision = Math.max(precision, digits);
    }
    if (precision < 0) precision = Math.max(...counts.keys());
    // Ten units of the last significant decimal place. Do not round inputs.
    return precision === 0 ? '10' : precision === 1 ? '1' : '0.' + '0'.repeat(precision - 2) + '1';
  }

  const rangeBoundText = value => String(value ?? '').trim();

  function normalizeRangeBounds(lower, upper, side, cap, commit, floor = null) {
    const bound = value => {
      const text = rangeBoundText(value);
      if (!text) return { text: '', number: null };
      const number = Number(text);
      if (cap != null && number > cap) return { text: String(cap), number: cap };
      if (floor != null && number < floor) return { text: String(floor), number: floor };
      if (Number.isFinite(number)) return { text, number };
      return { text: commit ? '' : text, number: null, invalid: !commit };
    };
    const lo = bound(lower), hi = bound(upper);
    let min = lo.text, max = hi.text, inverted = false;
    if (lo.number != null && hi.number != null && lo.number > hi.number) {
      if (side === 'min' && (commit || hi.number >= 0)) min = max;
      else if (commit) max = min;
      else inverted = true;
    }
    return { min, max, inverted, minInvalid: !!lo.invalid, maxInvalid: !!hi.invalid };
  }

  // The host supplies local readings and text. Cache only within one dataset.
  function rangeControls({ rows, read, messages = () => ({}), floor = null }) {
    let source;
    const steps = new Map();
    function step(key) {
      if (!key) return 'any';
      const current = rows();
      if (current !== source) {
        steps.clear();
        source = current;
      }
      if (!steps.has(key)) steps.set(key, representativeStep(current || [], row => read(row, key)));
      return steps.get(key);
    }
    function configure(input, key, side) {
      const text = messages(key, side);
      input.type = 'number';
      input.inputMode = 'decimal';
      input.step = step(key);
      input.dataset.rangeSide = side;
      if (text.placeholder) input.placeholder = text.placeholder;
      if (text.label) input.setAttribute('aria-label', text.label);
      return input;
    }
    function sync(minEl, maxEl, cap, bounds) {
      const lo = bounds.minInvalid ? '' : rangeBoundText(bounds.min);
      const hi = bounds.maxInvalid ? '' : rangeBoundText(bounds.max);
      const text = messages(null, null);
      if (minEl) {
        if (floor != null) minEl.min = String(floor);
        minEl.max = hi && cap != null ? String(Math.min(Number(hi), cap)) : hi || rangeBoundText(cap);
        minEl.setCustomValidity?.(bounds.minInvalid ? text.invalid || '' : '');
      }
      if (maxEl) {
        maxEl.min = lo || rangeBoundText(floor);
        maxEl.max = rangeBoundText(cap);
        maxEl.setCustomValidity?.(bounds.maxInvalid ? text.invalid || '' :
          bounds.inverted ? (text.inverted?.(lo) || '') : '');
      }
    }
    function apply(minEl, maxEl, lower, upper, side, cap, commit) {
      const lo = rangeBoundText(minEl ? minEl.value : lower);
      const hi = rangeBoundText(maxEl ? maxEl.value : upper);
      const bounds = normalizeRangeBounds(lo, hi, side, cap, commit, floor);
      if (minEl && !bounds.minInvalid && bounds.min !== lo) minEl.value = bounds.min;
      if (maxEl && !bounds.maxInvalid && !bounds.inverted && bounds.max !== hi) maxEl.value = bounds.max;
      sync(minEl, maxEl, cap, bounds);
      return { min: bounds.minInvalid ? '' : bounds.min,
        max: bounds.maxInvalid || bounds.inverted ? '' : bounds.max, inverted: bounds.inverted };
    }
    return { step, configure, sync, apply, clear: () => steps.clear() };
  }

  function monthIndex(now = new Date(), offsetMinutes = 0) {
    const local = new Date(now.getTime() + offsetMinutes * 60000);
    return local.getUTCFullYear() * 12 + local.getUTCMonth();
  }

  function listingMonths(value) {
    const months = [];
    const dates = /(?:^|[^\d])((?:19|20)\d{2})\s*[.\/年-]\s*(0?[1-9]|1[0-2])(?!\d)/g;
    for (const m of String(value ?? '').matchAll(dates)) months.push(Number(m[1]) * 12 + Number(m[2]) - 1);
    return months;
  }

  function inListingWindow(current, months, year, { years = 3, allowMissingYear = false, modelYearLead = 0 } = {}) {
    if (!Number.isSafeInteger(current) || !Number.isSafeInteger(years) || years < 1) return false;
    if (!months.length) {
      if (year == null || year === '') return allowMissingYear;
      // A model-year label may lead the actual launch. An explicit future
      // launch month always wins, irrespective of the local year convention.
      if (!/^\d{4}$/.test(String(year)) || ![0, 1].includes(modelYearLead)) return false;
      const now = Math.floor(current / 12);
      return Number(year) >= now - years + 1 && Number(year) <= now + modelYearLead;
    }
    const first = Math.min(...months);
    return first > current - years * 12 && first <= current;
  }

  // Only a known, positive maximum can exclude an electric variant. The
  // adapters classify the powertrain and parse cycle-specific measurements.
  function belowRangeLimit(ranges, limit, invalid) {
    let best=0;
    for (const value of ranges) {
      const km=Number(value);
      if (Number.isFinite(km) && km!==invalid && km>best) best=km;
    }
    return best>0 && best<=limit;
  }

  // Run the listing gate before batch normalization. Reapply eligibility
  // if joining evidence restored missing powertrain or range information.
  // The original row order also defines tie order throughout the UI.
  function buildInventory(source, current, {
    prepare, months, listed, normalize, exclude, corroborate, index
  }) {
    const scope=[], dates=new Map();
    for (const input of source) {
      const row=prepare ? prepare(input) : input;
      if (row==null) continue;
      const stamps=months?.(row);
      if (!listed(row,current,stamps)) continue;
      scope.push(row);
      if (months && index) dates.set(row,stamps);
    }
    let rows=normalize ? normalize(scope) : scope;
    rows=rows.filter(row=>!exclude(row));
    if (corroborate) {
      corroborate(rows);
      rows=rows.filter(row=>!exclude(row));
    }
    if (!index) return rows;
    return rows.map(row=>index(row,current,dates.get(row) ?? months?.(row)));
  }

  // Count a term once per variant regardless of how many sources supplied
  // it. Never show a partial options list when the configured bound is hit.
  function choiceCounts(rows,read,{accept=()=>true,limit=Infinity}={}) {
    const counts=new Map();
    for (const row of rows) {
      for (const value of new Set(read(row))) {
        if (!accept(value)) continue;
        counts.set(value,(counts.get(value)||0)+1);
        if (counts.size>limit) return new Map();
      }
    }
    return counts;
  }

  function coverageProfile(fields,variants) {
    let reported=0, known=0, sheetOnly=0, majority=0;
    for (const field of fields) {
      if (!field.known) continue;
      reported++;
      known+=field.known;
      sheetOnly+=field.sheetOnly||0;
      if (field.known*2>=variants) majority++;
    }
    return {reported,known,sheetOnly,mean:variants ? known/variants : 0,majority};
  }

  function gridBounds(a, b) {
    return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row),
      left: Math.min(a.col, b.col), right: Math.max(a.col, b.col) };
  }


  // Spreadsheet-friendly export and selection use the same quoting policy.
  function delimitedCell(raw, { separator = ',', alwaysQuote = false, protect = true } = {}) {
    let value = String(raw ?? '');
    if (protect && /^\s*[=+@-]/.test(value)) value = "'" + value;
    return alwaysQuote || value.includes(separator) || /["\r\n]/.test(value)
      ? '"' + value.replace(/"/g, '""') + '"' : value;
  }

  function csvText(rows, columns, read, { title = x => x, newline = '\r\n', ...policy } = {}) {
    const line = field => columns.map(col => delimitedCell(field(col), policy)).join(',');
    const lines = [line(title)];
    for (const row of rows) lines.push(line(col => read(row, col)));
    return '\ufeff' + lines.join(newline);
  }

  function download(doc, name, type, content) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = doc.createElement('a');
    try {
      link.href = url;
      link.download = name;
      doc.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      const revoke = () => URL.revokeObjectURL(url);
      if (typeof setTimeout === 'function') setTimeout(revoke, 5000);
      else revoke();
    }
  }

  function bindGrid(doc, win, body, { read, status, describe, ignore = 'summary,label' }) {
    if (!body || !doc.addEventListener || !win.getSelection) return () => {};
    let anchor, last, box, previousText, notice;
    const locate = node => {
      const cell = node?.closest?.('td');
      if (cell?.parentNode?.parentNode !== body) return null;
      return { row: cell.parentNode.sectionRowIndex, col: cell.cellIndex };
    };
    const same = (a, b) => a && b.row === a.row && b.col === a.col;
    function highlight(on) {
      if (!box) return;
      for (let i = box.top; i <= box.bottom; i++) {
        const cells = body.rows[i]?.cells;
        for (let j = box.left; j <= box.right; j++) cells?.[j]?.classList.toggle('cell-selected', on);
      }
    }
    function finish() {
      anchor = null;
      body.classList.remove('selecting-cells');
    }
    function clear() {
      finish();
      highlight(false);
      if (box && status && status.textContent === notice) status.textContent = previousText;
      box = last = null;
    }
    doc.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      clear();
      if (e.target.closest?.('a,input,select,button,textarea,[contenteditable]') ||
          (ignore && e.target.closest?.(ignore))) return;
      anchor = locate(e.target);
    });
    doc.addEventListener('mousemove', e => {
      if (!anchor) return;
      if (!(e.buttons & 1)) return finish();
      const hit = locate(e.target);
      if (!hit || same(last, hit) || (!box && same(anchor, hit))) return;
      e.preventDefault();
      win.getSelection()?.removeAllRanges();
      body.classList.add('selecting-cells');
      highlight(false);
      last = hit;
      box = gridBounds(anchor, hit);
      highlight(true);
      if (status && describe) {
        if (status.textContent !== notice) previousText = status.textContent;
        notice = describe(box.bottom - box.top + 1, box.right - box.left + 1);
        status.textContent = notice;
      }
    });
    doc.addEventListener('mouseup', finish);
    win.addEventListener('blur', clear);
    doc.addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === 'Tab') clear(); });
    doc.addEventListener('copy', e => {
      if (!box || !e.clipboardData || e.defaultPrevented ||
          doc.activeElement?.matches?.('input,textarea,select,[contenteditable]') ||
          !win.getSelection()?.isCollapsed) return;
      const lines = [];
      for (let i = box.top; i <= box.bottom; i++) {
        const fields = [];
        for (let j = box.left; j <= box.right; j++) {
          const cell = body.rows[i]?.cells[j];
          if (!cell) return clear();
          fields.push(delimitedCell(read(cell), { separator: '\t' }));
        }
        lines.push(fields.join('\t'));
      }
      e.clipboardData.setData('text/plain', lines.join('\r\n'));
      e.preventDefault();
    });
    return clear;
  }

  // Dynamically place columns under already-present ancestor groups in first-seen
  // order so newly enabled columns never duplicate parent headers. Within each
  // leaf group, an optional canonical order keeps related fields (e.g. L/W/H) aligned.
  function arrangeColumns(columns, pathOf, {
    keyOf = col => col,
    order,
    groupBy = 'all',
    pinned,
  } = {}) {
    const list = Array.from(columns || []);
    if (list.length < 2) return list;
    const fixed = [], rest = [];
    for (const col of list) {
      if (pinned && pinned(col)) fixed.push(col);
      else rest.push(col);
    }
    if (rest.length < 2) return fixed.concat(rest);
    let rankMap = null, compare = null;
    if (order && typeof order.has === 'function' && typeof order.get === 'function') rankMap = order;
    else if (Array.isArray(order)) {
      rankMap = new Map();
      order.forEach((key, i) => { if (!rankMap.has(key)) rankMap.set(key, i); });
    } else if (typeof order === 'function') compare = order;

    function sortLeaf(entries) {
      if (entries.length < 2 || (!rankMap && !compare)) return entries.map(e => e.col);
      const copy = entries.slice();
      if (rankMap) {
        copy.sort((a, b) => {
          const ra = rankMap.has(keyOf(a.col)) ? rankMap.get(keyOf(a.col)) : Infinity;
          const rb = rankMap.has(keyOf(b.col)) ? rankMap.get(keyOf(b.col)) : Infinity;
          return ra - rb || a.index - b.index;
        });
      } else {
        copy.sort((a, b) => compare(a.col, b.col) || a.index - b.index);
      }
      return copy.map(e => e.col);
    }

    if (groupBy === 'leaf') {
      const buckets = new Map();
      rest.forEach((col, index) => {
        const ids = (pathOf(col) || []).map(part => part?.id ?? '');
        const key = JSON.stringify(ids);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push({ col, index });
      });
      const out = fixed.slice();
      for (const bucket of buckets.values()) out.push(...sortLeaf(bucket));
      return out;
    }

    const root = { children: new Map(), entries: [] };
    rest.forEach((col, index) => {
      const ids = (pathOf(col) || []).map(part => part?.id ?? '');
      let node = root;
      for (const id of ids) {
        if (!node.children.has(id)) node.children.set(id, { children: new Map(), entries: [] });
        node = node.children.get(id);
      }
      node.entries.push({ col, index });
    });
    const out = fixed.slice();
    function collect(node) {
      if (node.entries.length) out.push(...sortLeaf(node.entries));
      for (const child of node.children.values()) collect(child);
    }
    collect(root);
    return out;
  }

  function groupHeaders(doc, columns, pathOf, caption = (cell, value) => { cell.textContent = value; }) {
    const rows = ['table-major-row', 'table-minor-row'].map(name => {
      const row = doc.createElement('tr');
      row.className = name;
      return row;
    });
    const previous = [], cells = [];
    for (const column of columns) {
      const path = pathOf(column);
      let changed = false;
      for (let i = 0; i < rows.length; i++) {
        changed ||= previous[i] !== path[i].id;
        if (changed || !cells[i]) {
          const cell = doc.createElement('th');
          cell.scope = 'colgroup';
          cell.colSpan = 1;
          caption(cell, path[i].label);
          rows[i].appendChild(cell);
          cells[i] = cell;
        } else cells[i].colSpan++;
        previous[i] = path[i].id;
      }
    }
    return rows;
  }

  function columnHeaders(doc,head,columns,{
    path,caption,classes,keyOf=key=>key,widths,sort,filter,markTag='span'
  }) {
    const groups=groupHeaders(doc,columns,path,caption);
    const names=nodeWithClass(doc,'tr','table-column-row');
    const controls=nodeWithClass(doc,'tr','filter-row');
    for (const column of columns) {
      const key=keyOf(column);
      const cls=classes(column) || '';
      const title=nodeWithClass(doc,'th',cls);
      title.scope='col';
      const button=nodeWithClass(doc,'button','sort-button');
      button.type='button';
      button.dataset.column=key;
      const name=nodeWithClass(doc,'span','col-header-text');
      const mark=doc.createElement(markTag);
      sort(column,{title,button,name,mark});
      button.appendChild(name);
      button.appendChild(mark);
      title.appendChild(button);
      names.appendChild(title);
      const editor=nodeWithClass(doc,'th',cls);
      filter(column,editor,cls);
      controls.appendChild(editor);
      if (widths) {
        setCellWidth(title,widths[key]);
        setCellWidth(editor,widths[key]);
      }
    }
    head.setAttribute('data-measured','false');
    if (head.replaceChildren) head.replaceChildren(...groups,names,controls);
    else {
      head.textContent='';
      for (const line of [...groups,names,controls]) head.appendChild(line);
    }
  }

  function applyGridPlan(body,table,plan) {
    body.style?.setProperty?.('--dense-scroll-max',plan.scrollCapPx+'px');
    body.style?.setProperty?.('--dense-scroll-max-mobile',plan.scrollCapMobilePx+'px');
    table.classList?.toggle?.('table-fit-content',Boolean(plan.fitContent));
  }

  function applyHeaderWidths(head,columns,widths,keyOf=key=>key) {
    for (const line of Array.from(head.rows || head.children).slice(-2)) {
      const cells=line.cells || line.children;
      if (cells.length!==columns.length) continue;
      columns.forEach((column,i)=>setCellWidth(cells[i],widths[keyOf(column)]));
    }
  }

  // Preserve the exact header being edited and cancel a superseded draw if
  // replacing a focused input ran a nested render synchronously.
  function renderGrid(doc,els,rows,columns,{
    page,size,all,active,plan,header,remember,keyOf,shouldScroll,cell,
    afterCell,progress,schedule,pause,keepHeader=false,arrange
  }) {
    const ordered=arrange ? arrange(columns) : columns;
    const pager=pageWindow(rows.length,page,size,all);
    const slice=all ? rows : rows.slice(pager.start,pager.end);
    const layout=plan(ordered,slice);
    remember?.(pager,slice,layout);
    if (!keepHeader) header(ordered,layout);
    if (!active()) return null;
    const {tableHead:head,tableBody:body,carTable:table,emptyState}=els;
    emptyState.hidden=!!rows.length;
    const reason=pause?.(pager);
    if (reason) {
      applyGridPlan(body,table,layout);
      applyHeaderWidths(head,ordered,layout.widths,keyOf);
      body.textContent='';
      body.setAttribute('aria-busy','false');
      if (els.tableRenderStatus) els.tableRenderStatus.textContent=reason;
    } else {
      renderRows(doc,body,slice,ordered,{
        active,progress,schedule,cell:(row,column)=>cell(row,column,layout),
        layout:{plan:layout,table,head,keyOf,shouldScroll,afterCell}
      });
    }
    return active() ? pager : null;
  }

  function measureHeader(head) {
    const rows = Array.from(head.children);
    const heights = rows.map(row => row.getBoundingClientRect?.().height || 0);
    if (!rows.length || heights.some(h => h <= 0)) return;
    let top = 0;
    rows.forEach((row, i) => {
      for (const cell of Array.from(row.children)) cell.style.top = top + 'px';
      top += heights[i];
    });
    head.setAttribute('data-measured', 'true');
    if (head.ownerDocument) fitTableViewport(head.ownerDocument);
  }

  // Only the last two header rows correspond to individual columns. Leave
  // group spans and live filter inputs in place when applying a new plan.
  function plannedCells(doc, body, columns, cell, {
    plan, table, head, keyOf = column => column, afterCell,
    shouldScroll = (td, key, row, dense) => dense && td.childElementCount >= 3,
  }) {
    applyGridPlan(body,table,plan);
    applyHeaderWidths(head,columns,plan.widths,keyOf);
    return (row, column) => {
      const td = cell(row, column);
      const key = keyOf(column);
      setCellWidth(td, plan.widths[key]);
      const dense = plan.denseColumns.has(key);
      if (dense) td.classList.add?.('col-dense-value');
      if (shouldScroll(td, key, row, dense) && !td.querySelector('.dense-cell-scroll')) {
        const box = doc.createElement('div');
        box.className = 'dense-cell-scroll';
        while (td.firstChild) box.appendChild(td.firstChild);
        td.appendChild(box);
      }
      afterCell?.(td,row,column);
      return td;
    };
  }

  function renderRows(doc, body, rows, columns, { active, cell, progress, schedule, layout }) {
    if (!active()) return;
    if (layout) cell = plannedCells(doc, body, columns, cell, layout);
    body.textContent = '';
    const size = Math.max(1, Math.min(100, Math.floor(1500 / Math.max(columns.length, 1))));
    let offset = 0;
    function batch() {
      if (!active()) return;
      const start = offset;
      const end = Math.min(offset + size, rows.length);
      while (offset < end) {
        const tr = doc.createElement('tr');
        for (const column of columns) tr.appendChild(cell(rows[offset], column));
        if (!active()) return;
        body.appendChild(tr);
        offset++;
      }
      const busy = offset < rows.length;
      body.setAttribute('aria-busy', String(busy));
      if (layout) fitScrollBoxes(body, start);
      progress(offset, rows.length);
      if (busy && active()) schedule(batch);
    }
    batch();
  }

  const DEFAULT_PAGE_SIZE = 200;
  const DEFAULT_PAGE_SIZES = Object.freeze([20, 50, 100, 200, 500, 1000]);

  function normalizePageSizes(steps) {
    const valid = Array.from(new Set((Array.isArray(steps) ? steps : DEFAULT_PAGE_SIZES)
      .map(Number).filter(n => Number.isSafeInteger(n) && n >= 1))).sort((a, b) => a - b);
    return valid.length ? valid : Array.from(DEFAULT_PAGE_SIZES);
  }

  function stepPageSize(current, direction, steps = DEFAULT_PAGE_SIZES) {
    const list = normalizePageSizes(steps);
    const n = Number(current);
    if (!Number.isFinite(n)) return DEFAULT_PAGE_SIZE;
    if (direction > 0) {
      for (const value of list) if (value > n) return value;
      return list[list.length - 1];
    }
    if (direction < 0) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i] < n) return list[i];
      return list[0];
    }
    return Math.max(1, Math.round(n));
  }

  function pageWindow(total, requested, size, all) {
    if (!Number.isSafeInteger(size) || size < 1) throw new RangeError('Invalid page size');
    const count = all ? 1 : Math.max(1, Math.ceil(total / size));
    const page = Number.isSafeInteger(requested) ? Math.min(count, Math.max(1, requested)) : 1;
    const start = (page - 1) * size;
    return { page, count, start, end: all ? total : Math.min(total, start + size) };
  }

  function renderPager(els, { page, count }, all, text) {
    if (els.tablePager) els.tablePager.hidden = count <= 1;
    els.pageInfo.textContent = text;
    if (els.tableDisplayMode) els.tableDisplayMode.value = all ? 'all' : 'paged';
    if (els.applyPageSize) els.applyPageSize.disabled = all;
    if (els.pageSizeToggle) {
      els.pageSizeToggle.disabled = all;
      if (all) els.pageSizeToggle.setAttribute('aria-expanded', 'false');
    }
    if (els.pageSizeMenu) {
      if (all) els.pageSizeMenu.hidden = true;
      const active = String(els.pageSize.value ?? '');
      for (const opt of Array.from(els.pageSizeMenu.children || [])) {
        opt.setAttribute?.('aria-selected', String(opt.dataset?.pageSize === active));
      }
    }
    els.pageSize.disabled = els.pageJump.disabled = els.goPage.disabled = all;
    els.pageJump.max = String(count);
    els.pageJump.value = String(page);
    els.prevPage.disabled = page <= 1;
    els.nextPage.disabled = page >= count;
    const doc = els.tablePager?.ownerDocument || els.pageSize?.ownerDocument;
    if (doc) fitTableViewport(doc);
  }

  function bindPager(els, { current, go, resize, display, draft, pageSizes }) {
    const rawList = pageSizes || (els.pageSize.dataset?.pageSizes
      ? els.pageSize.dataset.pageSizes.split(',').map(Number) : DEFAULT_PAGE_SIZES);
    const steps = normalizePageSizes(rawList);
    let editing = false;
    let stepped = null;

    const submit = (input, button, commit) => {
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        commit();
      });
      button?.addEventListener('click', commit);
    };
    const closeMenu = () => {
      if (els.pageSizeMenu) els.pageSizeMenu.hidden = true;
      els.pageSizeToggle?.setAttribute?.('aria-expanded', 'false');
    };
    const applySize = size => {
      editing = false;
      stepped = null;
      els.pageSize.value = String(size);
      draft?.(null);
      closeMenu();
      resize(size);
    };
    const changeSize = () => {
      const size = Number(els.pageSize.value);
      editing = false;
      draft?.(null);
      if (stepped != null && size === stepped) {
        stepped = null;
        return;
      }
      stepped = null;
      if (Number.isSafeInteger(size) && size >= 1) resize(size);
      else els.pageSize.value = String(current().size);
    };
    els.pageSize.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const base = Number(els.pageSize.value);
      const from = Number.isFinite(base) && base >= 1 ? base : current().size;
      applySize(stepPageSize(from, event.key === 'ArrowUp' ? 1 : -1, steps));
    });
    els.pageSize.addEventListener('input', event => {
      const raw = String(els.pageSize.value ?? '');
      const prev = current().size;
      const num = Number(raw);
      if (!editing && event && 'inputType' in event && event.inputType == null &&
          Number.isSafeInteger(num) && Math.abs(num - prev) === 1) {
        const next = stepPageSize(prev, num > prev ? 1 : -1, steps);
        els.pageSize.value = String(next);
        draft?.(null);
        stepped = next;
        if (next !== prev) resize(next);
        return;
      }
      stepped = null;
      editing = raw !== String(prev);
      draft?.(editing ? raw : null);
    });
    els.pageSize.addEventListener('change', changeSize);
    submit(els.pageSize, els.applyPageSize, changeSize);
    if (els.pageSizeToggle && els.pageSizeMenu) {
      els.pageSizeToggle.addEventListener('click', event => {
        event.preventDefault?.();
        event.stopPropagation?.();
        if (els.pageSizeToggle.disabled) return;
        const open = !!els.pageSizeMenu.hidden;
        els.pageSizeMenu.hidden = !open;
        els.pageSizeToggle.setAttribute?.('aria-expanded', String(open));
        if (open) {
          const active = String(els.pageSize.value ?? '');
          for (const opt of Array.from(els.pageSizeMenu.children || [])) {
            opt.setAttribute?.('aria-selected', String(opt.dataset?.pageSize === active));
          }
        }
      });
      els.pageSizeMenu.addEventListener('click', event => {
        const opt = event.target?.closest?.('[data-page-size]') || (event.target?.dataset?.pageSize ? event.target : null);
        if (!opt) return;
        event.preventDefault?.();
        event.stopPropagation?.();
        const size = Number(opt.dataset.pageSize);
        if (Number.isSafeInteger(size) && size >= 1) applySize(size);
      });
      const doc = els.pageSize.ownerDocument;
      doc?.addEventListener?.('click', event => {
        if (els.pageSizeMenu.hidden) return;
        if (els.pageSizeMenu.contains?.(event.target) || els.pageSizeToggle.contains?.(event.target)) return;
        closeMenu();
      });
      doc?.addEventListener?.('keydown', event => {
        if (event.key === 'Escape' && !els.pageSizeMenu.hidden) closeMenu();
      });
    }
    els.tableDisplayMode?.addEventListener('change', e => display(e.target.value === 'all'));
    els.prevPage.addEventListener('click', () => go(Math.max(1, current().page - 1)));
    els.nextPage.addEventListener('click', () => go(current().page + 1));
    submit(els.pageJump, els.goPage, () => {
      const raw = String(els.pageJump.value ?? '').trim();
      const page = Number(raw);
      if (!raw || !Number.isSafeInteger(page)) els.pageJump.value = String(current().page);
      else go(Math.max(1, Math.min(Number(els.pageJump.max) || 1, page)));
    });
  }

  function bindSearch(input, apply) {
    let composing = false;
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', e => {
      composing = false;
      apply(e.target.value);
    });
    input.addEventListener('input', e => {
      if (!composing && !e.isComposing) apply(e.target.value);
    });
  }

  function renderSidebar(els, collapsed, caption) {
    if (els.sidePanel) els.sidePanel.hidden = collapsed;
    if (els.workspace) {
      const classes = els.workspace.className.split(/\s+/).filter(c => c && c !== 'side-panel-collapsed');
      if (collapsed) classes.push('side-panel-collapsed');
      els.workspace.className = classes.join(' ');
    }
    if (els.toggleSidePanel) {
      els.toggleSidePanel.setAttribute('aria-expanded', String(!collapsed));
      caption(els.toggleSidePanel, collapsed);
    }
  }

  function renderView(els, table, { heroInTable = true } = {}) {
    if (els.filterCenter) els.filterCenter.hidden = false;
    els.tableRegion.hidden = !table;
    for (const name of ['cardList', 'cardToolbar', 'centerActions', 'mobileFilterActions']) {
      if (els[name]) els[name].hidden = table;
    }
    if (els.centerHero) els.centerHero.hidden = table && !heroInTable;
    if (els.workspace) {
      const classes = els.workspace.className.split(/\s+/).filter(c => c && c !== 'mode-table' && c !== 'mode-center');
      classes.push(table ? 'mode-table' : 'mode-center');
      els.workspace.className = classes.join(' ');
    }
    for (const [button, on] of [[els.centerMode, !table], [els.tableMode, table]]) {
      button.className = on ? 'segment active' : 'segment';
      button.setAttribute('aria-pressed', String(on));
    }
    const doc = els.tableRegion?.ownerDocument || els.workspace?.ownerDocument;
    if (table && doc) fitTableViewport(doc);
  }

  const panelBindings = new WeakMap();
  function bindPanel(button, body, caption) {
    if (!button || !body) return;
    const paint = () => {
      button.setAttribute('aria-expanded', String(!body.hidden));
      caption(button, body.hidden);
    };
    if (!panelBindings.has(button)) button.addEventListener('click', () => panelBindings.get(button)());
    panelBindings.set(button, () => { body.hidden = !body.hidden; paint(); });
    paint();
  }

  const columnTreeSyncs = new WeakMap();
  function columnTree(doc, target, groups, { title, subtitle, populate, expanded, onToggle, groupLabel }) {
    const scroll = target.scrollTop;
    target.textContent = '';
    const toggles = [];
    let syncing = false;

    function tagOf(node) {
      return String(node?.tagName || node?.tag || '').toLowerCase();
    }
    function leafCheckboxes(root, out = []) {
      for (const child of Array.from(root?.children || [])) {
        if (tagOf(child) === 'input' && child.type === 'checkbox' && !child.dataset?.groupLevel) {
          out.push(child);
        } else {
          leafCheckboxes(child, out);
        }
      }
      return out;
    }
    function syncAll() {
      for (const { box, scope } of toggles) {
        const leaves = leafCheckboxes(scope);
        const mutable = leaves.filter(leaf => !leaf.disabled);
        if (!leaves.length) {
          box.disabled = true;
          box.checked = false;
          box.indeterminate = false;
          continue;
        }
        if (!mutable.length) {
          const count = leaves.filter(leaf => leaf.checked).length;
          box.disabled = true;
          box.checked = count === leaves.length;
          box.indeterminate = count > 0 && count < leaves.length;
          continue;
        }
        box.disabled = false;
        const checkedMutable = mutable.filter(leaf => leaf.checked).length;
        box.checked = checkedMutable === mutable.length;
        box.indeterminate = !box.checked && leaves.some(leaf => leaf.checked);
      }
    }
    function notifyLeaf(leaf) {
      if (typeof leaf.dispatchEvent === 'function') {
        const Ev = doc.defaultView?.Event || (typeof Event === 'function' ? Event : null);
        if (Ev) {
          leaf.dispatchEvent(new Ev('change', { bubbles: true }));
          return;
        }
      }
      leaf.onchange?.({ target: leaf });
      leaf.fire?.('change');
      target.fire?.('change', { target: leaf });
    }
    function makeGroupToggle(level, scope, captionNode, group) {
      const box = doc.createElement('input');
      box.type = 'checkbox';
      box.className = 'column-group-toggle';
      box.dataset.groupLevel = level;
      const aria = groupLabel ? groupLabel(level, group, captionNode) : String(captionNode?.textContent || '').trim();
      if (aria) box.setAttribute('aria-label', aria);
      box.addEventListener('click', event => { event.stopPropagation?.(); });
      box.addEventListener('change', event => {
        event.stopPropagation?.();
        const checked = Boolean(box.checked);
        const changed = leafCheckboxes(scope).filter(leaf => !leaf.disabled && Boolean(leaf.checked) !== checked);
        if (!changed.length) {
          syncAll();
          return;
        }
        if (onToggle) {
          for (const leaf of changed) leaf.checked = checked;
          onToggle(changed.map(leaf => leaf.dataset?.column ?? leaf.value), checked, { level, group, leaves: changed });
        } else {
          syncing = true;
          try {
            for (const leaf of changed) {
              leaf.checked = checked;
              notifyLeaf(leaf);
            }
          } finally {
            syncing = false;
          }
        }
        syncAll();
      });
      toggles.push({ box, scope });
      return box;
    }
    function enhanceNestedGroups(root, group) {
      for (const child of Array.from(root?.children || [])) {
        if (tagOf(child) === 'details') {
          const summary = Array.from(child.children || []).find(n => tagOf(n) === 'summary');
          const hasToggle = Array.from(summary?.children || []).some(n => n.dataset?.groupLevel);
          if (summary && !hasToggle) {
            const labelNode = nodeWithClass(doc, 'span', 'column-group-title');
            if (summary.childNodes?.length) {
              while (summary.firstChild) labelNode.appendChild(summary.firstChild);
            } else if (summary.children?.length) {
              for (const node of summary.children.splice(0)) labelNode.appendChild(node);
            } else {
              labelNode.textContent = summary.textContent || '';
              summary.textContent = '';
            }
            const box = makeGroupToggle('family', child, labelNode, group);
            summary.appendChild(box);
            summary.appendChild(labelNode);
          }
        }
        enhanceNestedGroups(child, group);
      }
    }

    let section, previous;
    for (const group of groups) {
      if (!group.columns.length) continue;
      if (!section || previous !== group.major) {
        section = doc.createElement('section');
        section.className = 'column-major-group';
        const heading = doc.createElement('h3');
        heading.className = 'column-major-heading';
        const headingText = nodeWithClass(doc, 'span', 'column-group-title');
        title(headingText, group);
        const majorToggle = makeGroupToggle('major', section, headingText, group);
        heading.appendChild(majorToggle);
        heading.appendChild(headingText);
        heading.addEventListener?.('click', event => {
          if (event.target === majorToggle || majorToggle.disabled) return;
          if (typeof majorToggle.click === 'function') majorToggle.click();
        });
        section.appendChild(heading);
        target.appendChild(section);
        previous = group.major;
      }
      const minor = doc.createElement('details');
      minor.className = 'column-minor-group';
      minor.dataset.group = group.minor;
      minor.open = expanded ? !!expanded(group) : true;
      const summary = doc.createElement('summary');
      const summaryText = nodeWithClass(doc, 'span', 'column-group-title');
      subtitle(summaryText, group, group.columns.length);
      const minorToggle = makeGroupToggle('minor', minor, summaryText, group);
      summary.appendChild(minorToggle);
      summary.appendChild(summaryText);
      minor.appendChild(summary);
      populate(minor, group);
      enhanceNestedGroups(minor, group);
      section.appendChild(minor);
    }
    if (!columnTreeSyncs.has(target) && typeof target.addEventListener === 'function') {
      target.addEventListener('change', () => columnTreeSyncs.get(target)?.());
    }
    columnTreeSyncs.set(target, () => { if (!syncing) syncAll(); });
    syncAll();
    target.scrollTop = scroll;
  }

  function renderHistory(doc, list, items, { empty, name, decorate }) {
    list.textContent = '';
    if (!items.length) return empty(list);
    items.forEach((item, index) => {
      const row = doc.createElement('div');
      row.className = 'history-item';
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = name(item);
      row.appendChild(button);
      decorate(row, button, item, index);
      list.appendChild(row);
    });
  }

  // Field names and priority parsing remain local. The editing state and
  // action rules are identical for both simple and grouped option lists.
  function renderSortEditor(doc, els, levels, options) {
    const { labels, fields, read, write, changed, next } = options;
    const container = els.customSortLevels;
    if (!container) return;
    function node(tag, value) {
      const el = doc.createElement(tag);
      if (value !== undefined) el.textContent = value;
      return el;
    }
    container.textContent = '';
    const candidate = next();
    els.addSortLevel.disabled = !candidate;
    els.addSortLevel.onclick = () => {
      if (!candidate) return;
      levels.push(candidate);
      changed(true);
    };
    els.clearSortLevels.onclick = () => {
      levels.length = 0;
      changed(true, true);
    };
    levels.forEach((level, index) => {
      const row = node('div');
      row.className = 'sort-level';
      row.dataset.index = String(index);
      function control(role, field, value, edit) {
        const label = node('label', labels[role]);
        field.dataset.role = role;
        field.value = value;
        field.setAttribute('aria-label', labels[role]);
        field.addEventListener(role === 'customOrder' ? 'input' : 'change', () => {
          edit(field.value);
          changed(role === 'field');
        });
        label.appendChild(field);
        row.appendChild(label);
      }
      const select = node('select');
      fields(select, level);
      control('field', select, level.field, value => {
        level.field = value;
        if (options.resetPriority) write(level, '');
      });
      const direction = node('select');
      for (const dir of ['asc', 'desc']) {
        const option = node('option', labels[dir]);
        option.value = dir;
        direction.appendChild(option);
      }
      control('dir', direction, level.dir || 'asc', value => { level.dir = value; });
      const priority = node('textarea');
      priority.placeholder = labels.placeholder;
      priority.rows = 1;
      control('customOrder', priority, read(level), value => write(level, value));
      for (const [role, delta] of [['up', -1], ['down', 1], ['remove', 0]]) {
        const button = node('button', labels[role]);
        button.type = 'button';
        button.className = 'text-button';
        button.dataset.role = role;
        const destination = index + delta;
        button.disabled = destination < 0 || destination >= levels.length;
        button.addEventListener('click', () => {
          if (button.disabled || levels[index] !== level) return;
          levels.splice(index, 1);
          if (delta) levels.splice(destination, 0, level);
          changed(true);
        });
        row.appendChild(button);
      }
      container.appendChild(row);
    });
  }

  function placePopup(win, panel, anchor, close) {
    if (!anchor?.getBoundingClientRect) return;
    const rect = anchor.getBoundingClientRect();
    if (!anchor.isConnected || !rect.width || rect.bottom < 0 || rect.top > win.innerHeight) {
      close();
      return;
    }
    const below = win.innerHeight - rect.bottom;
    const above = below < 260 && rect.top > below;
    panel.style.left = Math.max(8, Math.min(rect.left, win.innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.maxHeight = Math.max(100, Math.min(320, (above ? rect.top : below) - 12)) + 'px';
    panel.style.top = above ? 'auto' : rect.bottom + 4 + 'px';
    panel.style.bottom = above ? (win.innerHeight - rect.top + 4) + 'px' : 'auto';
  }

  function activateFilterTab(container, id, focusPane = false) {
    const tabs = Array.from(container.querySelectorAll('.major-category-button'));
    if (!tabs.some(tab => tab.dataset.categoryId === id)) return false;
    for (const tab of tabs) {
      const selected = tab.dataset.categoryId === id;
      tab.setAttribute('aria-selected', String(selected));
      tab.className = 'major-category-button' + (selected ? ' active' : '');
    }
    for (const panel of container.querySelectorAll('.mobile-category-panel')) {
      panel.hidden = panel.dataset.categoryId !== id;
      if (!panel.hidden && focusPane) panel.focus?.({ preventScroll: true });
    }
    const pane = container.querySelectorAll('.minor-content-pane')[0];
    if (pane) pane.scrollTop = 0;
    return true;
  }

  function bindFilterTabs(container, activate) {
    container.addEventListener('click', event => {
      const tab = event.target.closest('.major-category-button');
      if (tab) activate(tab.dataset.categoryId, false);
    });
    container.addEventListener('keydown', event => {
      const tab = event.target.closest('.major-category-button');
      if (!tab) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate(tab.dataset.categoryId, true);
      } else if (['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
        const tabs = Array.from(container.querySelectorAll('.major-category-button'));
        const i = tabs.indexOf(tab);
        if (i < 0) return;
        event.preventDefault();
        const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 :
          (i + (event.key === 'ArrowUp' ? -1 : 1) + tabs.length) % tabs.length];
        activate(next.dataset.categoryId, false);
        next.focus?.({ preventScroll: true });
        next.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  function updateFilterBadges(container, selected) {
    for (const badge of container.querySelectorAll('.major-category-badge')) {
      const count = badge.keys.filter(selected).length;
      badge.textContent = String(count);
      badge.hidden = !count;
    }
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

  // A common-filter reset keeps pinned rules. A full reset starts at the
  // published inventory, including unknown sale status. Keep the distinction
  // in saved searches. Older searches still use the market's preset limits.
  function clearCatalogueFilters(state, emptyFields) {
    Object.assign(state, emptyFields);
    if (state.saleScope !== null) {
      state.saleScope = 'all';
      state.usePresetLimits = false;
    }
  }

  // Use the same decisions for the result and the scope breakdown. Count
  // each rejection only once, in display order, even for overlapping rules.
  function scopeInventory(rows, state, onSale, limits = []) {
    const active = state.usePresetLimits === false ? [] : limits.slice();
    if (state.saleScope === 'onSale') active.unshift(['onSale', onSale]);
    const steps = [];
    let remaining = rows;
    for (const [key, accepts] of active) {
      const before = remaining.length;
      remaining = remaining.filter(accepts);
      steps.push({key, removed: before - remaining.length, count: remaining.length});
    }
    return {rows:remaining, steps};
  }

  function sourceCoverage(rows, sources, read, verified=(_,seen)=>seen.size) {
    const perSource=Object.fromEntries(sources.map(id=>[id,0]));
    let twoSource=0, threeSource=0;
    for (const row of rows) {
      const seen=new Set(read(row));
      const count=verified(row,seen);
      if (count===2) twoSource++;
      if (count>=3) threeSource++;
      for (const source of seen) {
        if (Object.hasOwn(perSource,source)) perSource[source]++;
      }
    }
    return {perSource,twoSource,threeSource};
  }

  // Stable cross-market identifiers. Only compare coverage, never infer that
  // local feature definitions or test procedures are interchangeable.
  const vehicleFields = Object.freeze({
    length_mm:'mm', width_mm:'mm', height_mm:'mm', wheelbase_mm:'mm',
    seats:'count', doors:'count', kerb_kg:'kg', accel_s:'s', top_kmh:'km/h',
    drag_cd:'1', turn_radius_m:'m', boot_l:'L',
    city_noa:null, phone_key:null, sentry:null
  });

  // A market supplies the final filter values and the supporting reports
  // separately. A report can be withheld, stale or reference-only. It must
  // never promote a missing filter value, even if several sources agree.
  function evidenceCatalogue({market, fields, identify, read, reports, localFields, unit}) {
    const shared = Object.keys(vehicleFields);
    for (const key of shared) {
      if (!Object.hasOwn(fields,key) || !fields[key]) throw Error('Missing market field ' + key);
    }
    // A market can change the field list when loading a new catalogue. Local
    // names never shadow a portable ID, even for a field named "constructor".
    function definitions() {
      const names = new Set(shared.map(key=>fields[key]));
      const all = new Map(shared.map(key=>[key,fields[key]]));
      if (localFields) for (const field of localFields()) {
        if (typeof field !== 'string' || !field.trim()) throw Error('Invalid market field');
        if (!names.has(field)) all.set('local:'+field, field);
      }
      return all;
    }
    function selection(key) {
      if (key == null || key==='') return shared.map(id=>[id,fields[id]]);
      const all=definitions();
      if (!all.has(key)) throw Error('Unknown evidence field');
      return [[key,all.get(key)]];
    }
    function cell(row,key,field) {
      const {values, conflict=false, pending=false, applicable=true} = read(row,field,key);
      const local=!Object.hasOwn(vehicleFields,key);
      if (!Array.isArray(values) || values.some(v=>!local && vehicleFields[key]!==null
        ? !Number.isFinite(v) : !(typeof v==='boolean' || (typeof v==='string' && v.trim()) ||
          (local && Number.isFinite(v))))) {
        throw Error('Invalid observations for ' + key);
      }
      const observed = applicable && values.length>0;
      return {observed, values:applicable ? values : [],
        status:!applicable ? 'inapplicable' : conflict ? 'conflict' : pending ? 'pending' :
          observed ? 'reported' : 'unknown'};
    }
    function coverage(rows,selected) {
      const requested=new Map(selection(selected));
      return fieldCoverage(rows,requested.keys(),{
        classify(row,key) {
          const record=cell(row,key,requested.get(key));
          return {observed:record.observed,flags:[record.status]};
        }
      }).map(stat=>{
        const total=stat.total-(stat.counts.inapplicable||0);
        const missing=total-stat.observed;
        return {...stat,total,missing,missingRate:total ? missing/total : null};
      });
    }
    function snapshot(rows,selected) {
      const requested=selection(selected);
      const variants=Array.from(rows,row=>{
        const cells=Object.create(null);
        for (const [key,field] of requested) {
          const evidence=Array.from(reports(row,field,key),item=>({
            source:item.source, sourceId:item.sourceId ?? null,
            date:item.date ?? null, reference:item.reference ?? null,
            scope:item.scope ?? null, value:item.value, status:item.status ?? null,
          }));
          cells[key]={...cell(row,key,field),evidence};
        }
        return {identity:identify(row),cells};
      });
      const units=Object.fromEntries(requested.map(([key,field])=>
        [key,Object.hasOwn(vehicleFields,key) ? vehicleFields[key] : unit?.(field) ?? null]));
      return {schema:1,market,units,fields:Object.fromEntries(requested),variants};
    }
    return {coverage,snapshot,definitions};
  }

  // Expensive evidence extraction is opt-in. A refresh invalidates both
  // counts and the download, including when the selected market view changes.
  function evidencePanel(doc, catalogue, {labels, caption, fileName}) {
    const panel=doc.getElementById('catalogueEvidence');
    if (!panel || !panel.replaceChildren) return () => {};
    const summary=doc.createElement('summary');
    const scroll=nodeWithClass(doc,'div','evidence-scroll');
    const button=doc.createElement('button');
    button.type='button';
    button.className='text-button';
    const controls=nodeWithClass(doc,'div','evidence-options');
    const search=doc.createElement('input'), pick=doc.createElement('select');
    search.type='search';
    controls.append(search,pick);
    panel.replaceChildren(summary,controls,scroll,button);
    let rows=null, lastLabels=null, choices=null;
    function options() {
      const term=search.value.trim().toLowerCase();
      const wanted=pick.value;
      const option=(value,title)=>{
        const node=doc.createElement('option');
        node.value=value;
        node.textContent=title;
        return node;
      };
      const entries=term ? [] : [option('',lastLabels.group)];
      for (const [key,title] of choices) {
        if (term && !title.toLowerCase().includes(term) && !key.toLowerCase().includes(term)) continue;
        entries.push(option(key,title));
      }
      button.disabled=pick.disabled=!entries.length;
      if (!entries.length) entries.push(option('',lastLabels.none));
      pick.replaceChildren(...entries);
      pick.value=entries.some(entry=>entry.value===wanted) ? wanted : entries[0].value;
    }
    function draw() {
      if (!panel.open || !rows) return;
      if (!choices) {
        choices=new Map(Array.from(catalogue.definitions(),([key,field])=>[key,caption(key,field)]));
        controls.hidden=!lastLabels.group;
        if (!controls.hidden) {
          search.placeholder=lastLabels.search;
          search.setAttribute('aria-label',lastLabels.search);
          pick.setAttribute('aria-label',lastLabels.select);
          options();
        }
      }
      if (pick.disabled) { scroll.replaceChildren(); return; }
      const table=doc.createElement('table');
      const rowOf=(values,heading)=>{
        const tr=doc.createElement('tr');
        for (const value of values) {
          const c=doc.createElement(heading?'th':'td');
          c.textContent=String(value);
          tr.appendChild(c);
        }
        table.appendChild(tr);
      };
      rowOf(lastLabels.headings,true);
      for (const stat of catalogue.coverage(rows,pick.value)) {
        rowOf([choices.get(stat.field),stat.observed,stat.missing,stat.counts.conflict||0,
          stat.counts.pending||0,stat.total ? (100*stat.observed/stat.total).toFixed(1)+'%' : '—']);
      }
      scroll.replaceChildren(table);
    }
    panel.addEventListener('toggle',draw);
    search.addEventListener('input',()=>{
      if (!choices || !rows) return;
      options();
      draw();
    });
    pick.addEventListener('change',draw);
    button.addEventListener('click',()=>{
      if (rows && !pick.disabled) download(doc,fileName,'application/json',JSON.stringify(catalogue.snapshot(rows,pick.value)));
    });
    return items=>{
      panel.hidden=items==null;
      choices=null;
      rows=items;
      if (!rows) { scroll.replaceChildren(); return; }
      lastLabels=labels();
      summary.textContent=lastLabels.title;
      button.textContent=lastLabels.download;
      draw();
    };
  }

  // classify(row, field) returns {observed, flags} or an empty result for a
  // gap. Each flag in the list counts once per row, even for reference-only
  // evidence. Local applicability determines each field's denominator.
  function fieldCoverage(rows, fields, { classify, applicable = () => true }) {
    const stats = Array.from(fields, field => ({
      field, total: 0, observed: 0, counts: Object.create(null),
    }));
    for (const row of rows) {
      for (const stat of stats) {
        if (!applicable(row, stat.field)) continue;
        stat.total++;
        const cell = classify(row, stat.field);
        if (cell?.observed) stat.observed++;
        if (cell?.flags) {
          for (const flag of new Set(cell.flags)) {
            stat.counts[flag] = (stat.counts[flag] ?? 0) + 1;
          }
        }
      }
    }
    for (const stat of stats) {
      stat.missing = stat.total - stat.observed;
      stat.missingRate = stat.total ? stat.missing / stat.total : null;
    }
    return stats;
  }

  // Call once per independently ranked group. Keep its leading entries and
  // advance the remaining slots by a full window, wrapping within the tail.
  function rankedWindow(ranked, { limit, fixed = 0, cycle = 0 }) {
    if (![limit, fixed, cycle].every(n => Number.isSafeInteger(n) && n >= 0) || fixed > limit) {
      throw new RangeError('Invalid ranked window');
    }
    if (ranked.length <= limit || fixed === limit) return ranked.slice(0, limit);
    const result = ranked.slice(0, fixed);
    const tail = ranked.length - fixed;
    const width = limit - fixed;
    const start = Number(BigInt(cycle) * BigInt(width) % BigInt(tail));
    for (let i = 0; i < width; i++) result.push(ranked[fixed + (start + i) % tail]);
    return result;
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

  // classify(part, report) supplies {name, key?, grade?}. Skip null parts.
  // A denial or invalid grade vetoes the projection. Preserve the first
  // spelling and keep ungraded evidence separate from explicit assignments.
  function gradedMembers(reports, { split = report => [report], classify, compare }) {
    const groups = new Map();
    for (const report of reports) {
      for (const part of split(report)) {
        const term = classify(part, report);
        if (term == null) continue;
        const { name, key = name, grade = null } = term;
        if (typeof name !== 'string' || !name.trim() || !validReadingKey(key) ||
            (grade !== null && grade !== 'standard' && grade !== 'optional')) return null;
        if (!groups.has(key)) groups.set(key, {key, name, evidence: new Map()});
        const {evidence} = groups.get(key);
        if (!evidence.has(grade)) evidence.set(grade, new Set());
        evidence.get(grade).add(report);
      }
    }
    if (!groups.size) return null;
    const members = [];
    let conflict = false;
    for (const grade of ['standard', 'optional', null]) {
      for (const group of groups.values()) {
        const {evidence} = group;
        if (!evidence.has(grade) || (grade === null && evidence.size > 1)) continue;
        const disputed = evidence.has('standard') && evidence.has('optional');
        if (disputed) conflict = true;
        members.push({...group, grade, disputed});
      }
    }
    if (compare) members.sort(compare);
    return {members, conflict};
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

  // Keep one instance per choice group. A temporary restriction hides picks
  // until the next edit. Restoring a snapshot always discards hidden picks.
  function choiceControls(values, { allowed = () => true, title } = {}) {
    const known = new Set(values);
    let restricted = false;
    let picks = new Set();
    const enabled = value => known.has(value) && (!restricted || Boolean(allowed(value)));
    const selected = () => Array.from(picks).filter(enabled);

    function reset(saved = [], active = false, normalize = value => value) {
      restricted = Boolean(active);
      picks = new Set(Array.isArray(saved) ? saved.map(value => normalize(value)).filter(enabled) : []);
      return selected();
    }
    function restrict(active) {
      restricted = Boolean(active);
      return selected();
    }
    function change(value, checked) {
      if (enabled(value) && Boolean(checked) !== picks.has(value)) {
        if (restricted) picks = new Set(selected());
        if (checked) picks.add(value);
        else picks.delete(value);
      }
      return selected();
    }
    function sync(input, label, value) {
      input.type = 'checkbox';
      input.disabled = !enabled(value);
      input.checked = !input.disabled && picks.has(value);
      if (title && label) label.title = title(value, input.disabled) ?? '';
    }
    return { reset, restrict, change, selected, enabled, sync };
  }

  // Shared plug-in exclusion and energy choice policy across markets.
  // Mild hybrids (48V / MHEV) fold into the hybrid choice via aliases/fold;
  // no catch-all "other" option is offered. When plug-in exclusion is active,
  // non-plug choices are disabled and hidden from active selections until edited.
  function energyControls({
    values = ['bev', 'erev', 'phev', 'hev', 'ice'],
    plugIn = ['bev', 'erev', 'phev'],
    aliases = {},
    legacy = {},
    fold,
    title,
  } = {}) {
    if (!Array.isArray(values) || !values.length ||
        values.some(v => typeof v !== 'string' || !v.trim())) {
      throw new TypeError('Expected a non-empty list of energy choices');
    }
    const ordered = Object.freeze([...values]);
    const known = new Set(ordered);
    if (known.size !== ordered.length) throw new TypeError('Duplicate energy choice');
    if (!Array.isArray(plugIn) || !plugIn.length ||
        plugIn.some(v => typeof v !== 'string' || !known.has(v))) {
      throw new TypeError('Plug-in choices must be a non-empty subset of energy choices');
    }
    const plugList = Object.freeze(Array.from(new Set(plugIn)));
    const plugSet = new Set(plugList);
    for (const [name, map] of [['aliases', aliases], ['legacy', legacy]]) {
      if (!map || typeof map !== 'object' || Array.isArray(map)) {
        throw new TypeError(`Expected an object map for ${name}`);
      }
      for (const target of Object.values(map)) {
        if (typeof target !== 'string' || !known.has(target)) {
          throw new TypeError(`Unknown ${name} target energy choice`);
        }
      }
    }
    if (fold !== undefined && typeof fold !== 'function') {
      throw new TypeError('Expected fold to be a function');
    }
    function normalizeObservation(raw) {
      const folded = fold ? fold(raw) : raw;
      return typeof folded === 'string' && Object.hasOwn(aliases, folded)
        ? aliases[folded] : folded;
    }
    function normalizeSaved(raw) {
      const base = normalizeObservation(raw);
      return typeof base === 'string' && Object.hasOwn(legacy, base)
        ? legacy[base] : base;
    }
    const controls = choiceControls(ordered, {
      allowed: value => plugSet.has(value),
      title,
    });
    let activeRestriction = false;
    function isPlugIn(raw) {
      return plugSet.has(normalizeObservation(raw));
    }
    function matchesPlugIn(readings) {
      return Array.isArray(readings) && readings.length > 0 && readings.every(isPlugIn);
    }
    function matchesChoices(choices, readings) {
      if (!Array.isArray(choices) || !Array.isArray(readings)) return false;
      return matchesAllChoices(choices, readings.map(normalizeObservation));
    }
    function reset(saved = [], excludeNonPlug = false, normalize) {
      activeRestriction = Boolean(excludeNonPlug);
      return controls.reset(saved, activeRestriction, value => {
        const mapped = normalizeSaved(value);
        return normalize ? normalize(mapped) : mapped;
      });
    }
    function restrict(excludeNonPlug) {
      activeRestriction = Boolean(excludeNonPlug);
      return controls.restrict(activeRestriction);
    }
    function change(value, checked) {
      return controls.change(normalizeObservation(value), checked);
    }
    function enabled(value) {
      return controls.enabled(normalizeObservation(value));
    }
    function sync(input, label, value) {
      controls.sync(input, label, normalizeObservation(value));
    }
    function syncAll(entries) {
      for (const [input, label, value] of entries) sync(input, label, value);
    }
    return {
      values: ordered,
      plugIn: plugList,
      fold: normalizeObservation,
      isPlugIn,
      matchesPlugIn,
      matchesChoices,
      reset,
      restrict,
      change,
      selected: controls.selected,
      enabled,
      restricted: () => activeRestriction,
      sync,
      syncAll,
    };
  }

  // Extra pins are already local field IDs. Shared roles map through localKey.
  // exclude_non_plug is shared across markets; legacy adapters whose localKey
  // omits it (returning undefined) stay compatible until upgraded, and legacy
  // callers still passing it in extraPinned are accepted without duplication.
  function filterLayout(brandExclusion, localKey = id => id, { extraPinned = [] } = {}) {
    if (!Array.isArray(extraPinned)) throw new TypeError('Expected a list of pinned filters');
    const order = ['remote_start', brandExclusion, 'bluetooth_key', 'auto_headlight',
      'tire_pressure_display', 'bev_heat_pump', 'rain_sensor_wiper'].map(localKey);
    const nonPlug = localKey('exclude_non_plug');
    if (nonPlug !== undefined) order.push(nonPlug);
    const extraSeen = new Set();
    for (const id of extraPinned) {
      if (typeof id !== 'string' || !id.trim() || extraSeen.has(id)) {
        throw new TypeError('Missing or duplicate core filter');
      }
      extraSeen.add(id);
      if (nonPlug !== undefined && id === nonPlug) continue;
      order.push(id);
    }
    const pinned = new Set(order);
    if (pinned.size !== order.length || order.some(id => typeof id !== 'string' || !id.trim())) {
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

  // Shared cross-market display policies expressed via canonical semantic keys;
  // each market maps keys to its local column names through localKey (returning
  // null/undefined when a market does not carry a field).
  const DEFAULT_EXCLUDED_COLUMN_KEYS = Object.freeze(['adas_level', 'doors', 'mmwave_radar']);
  const SERIES_CARD_FIELD_KEYS = Object.freeze([
    'length_mm', 'width_mm', 'height_mm', 'drag_cd', 'turn_radius_m', 'boot_l', 'frunk_l',
  ]);
  const SERIES_CARD_EXCLUDED_KEYS = Object.freeze(['brand', 'vehicle_class']);

  function defaultVisibleColumns(columns, localKey = id => id, { extraExcluded = [] } = {}) {
    const excluded = new Set();
    for (const key of DEFAULT_EXCLUDED_COLUMN_KEYS) {
      const mapped = localKey(key);
      if (typeof mapped === 'string' && mapped.trim()) excluded.add(mapped);
    }
    for (const col of extraExcluded || []) {
      if (typeof col === 'string' && col.trim()) excluded.add(col);
    }
    return Array.from(columns || []).filter(col => !excluded.has(col));
  }

  function seriesCardLayout(localKey = id => id) {
    const mapKeys = keys => {
      const seen = new Set(), out = [];
      for (const key of keys) {
        const mapped = localKey(key);
        if (typeof mapped === 'string' && mapped.trim() && !seen.has(mapped)) {
          seen.add(mapped);
          out.push(mapped);
        }
      }
      return Object.freeze(out);
    };
    const fields = mapKeys(SERIES_CARD_FIELD_KEYS);
    const excluded = mapKeys(SERIES_CARD_EXCLUDED_KEYS);
    const excludedSet = new Set(excluded);
    return { fields, excluded, isExcluded: col => excludedSet.has(col) };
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
      rail.setAttribute('aria-orientation', 'vertical');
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
  // Runtime template. Only static, trusted elements are created here. A
  // site keeps the localized copy and mounts optional panels around slots.
  function catalogueShell(doc, {label, search, modeLabel, reset, cards, empty, layout={}}) {
    function element(tag,id,cls) {
      const node=doc.createElement(tag);
      if (id) node.id=id;
      if (cls) node.className=cls;
      return node;
    }
    function button(id,cls='text-button') {
      const node=element('button',id,cls);
      node.type='button';
      label(node,id);
      return node;
    }
    function install(id,build) {
      const slot=doc.querySelector?.('template#'+id);
      if (slot) slot.replaceWith(...build(slot.content));
    }
    function caption(tag,key,id,cls) {
      const node=element(tag,id,cls);
      label(node,key);
      return node;
    }
    // Market fragments are authored in the host HTML. Only move DOM nodes,
    // never interpret a label or an observation as markup.
    function project(target,slots,name) {
      const fragment=slots.querySelector('template[data-part="'+name+'"]');
      if (fragment) target.appendChild(fragment.content);
    }
    install('catalogueConditions',slots=>['core','common'].map(kind=>{
      const main=kind==='core';
      const section=element('section',kind+'ConditionSection');
      const heading=element('div',null,'center-section-header');
      const title=caption('h3',kind+'Heading',kind+'Heading');
      const note=element('small',kind+'Note');
      if (layout.note) note.textContent=layout.note;
      heading.append(title,note);
      const actions=element('div',null,'center-section-actions');
      if (main) project(actions,slots,'coreActions');
      else {
        const clear=button('clearCoreFilters'), restore=button('restoreCoreDefaults');
        if (layout.clearHint) clear.title=layout.clearHint;
        if (layout.restoreHint) restore.title=layout.restoreHint;
        actions.append(clear,restore);
      }
      if (actions.childElementCount) heading.appendChild(actions);
      section.append(heading,element('div',main?'coreConditionList':'centerConditionList','center-condition-list'));
      return section;
    }));
    install('catalogueSelected',()=>{
      const bar=element('div',null,'selected-tags-bar');
      const tags=element('div','selectedTags','selected-tags');
      if (layout.active) tags.setAttribute('aria-label',layout.active);
      const refresh=button('applyFilterRefresh','text-button apply-refresh-btn');
      if (layout.refreshHint) refresh.title=layout.refreshHint;
      bar.append(tags,refresh);
      return [bar];
    });
    install('cataloguePaging',slots=>{
      const panel=element('div',null,'quick-filters');
      const view=element('label'), size=element('div',null,'page-size-control');
      const display=element('select','tableDisplayMode');
      project(display,slots,'displayOptions');
      view.append(caption('span','displayLabel','displayLabel'),display);
      const sizeLabel=caption('label','rowsPerPage');
      sizeLabel.setAttribute('for','pageSize');
      const presets=normalizePageSizes(layout.pageSizes);
      const defaultSize=Number.isSafeInteger(layout.defaultPageSize) && layout.defaultPageSize>=1
        ? layout.defaultPageSize : DEFAULT_PAGE_SIZE;
      const input=element('input','pageSize');
      input.type='number';
      input.min='1';
      input.step='1';
      input.value=String(defaultSize);
      input.dataset.pageSizes=presets.join(',');
      const toggle=element('button','pageSizeToggle','page-size-toggle');
      toggle.type='button';
      toggle.textContent='▾';
      toggle.setAttribute('aria-haspopup','listbox');
      toggle.setAttribute('aria-expanded','false');
      const menu=element('div','pageSizeMenu','page-size-menu');
      menu.setAttribute('role','listbox');
      menu.hidden=true;
      for (const count of presets) {
        const option=element('button',null,'page-size-option');
        option.type='button';
        option.setAttribute('role','option');
        option.setAttribute('aria-selected',String(count===defaultSize));
        option.dataset.pageSize=String(count);
        option.textContent=String(count);
        menu.appendChild(option);
      }
      size.append(sizeLabel,input,toggle,menu);
      const status=element('span','tableRenderStatus');
      status.setAttribute('role','status');
      status.setAttribute('aria-live','polite');
      panel.append(view,size,button('applyPageSize'),status);
      project(panel,slots,'quickActions');
      return [panel];
    });
    install('catalogueSidebar',slots=>{
      function section(key,id,bodyId,toggleId,buttons=[]) {
        const region=element('section',id), heading=element('div',null,'panel-title-row');
        const toggle=element('button',toggleId,'link-button panel-toggle');
        toggle.type='button';
        toggle.setAttribute('aria-controls',bodyId);
        toggle.setAttribute('aria-expanded','true');
        if (layout.collapse) toggle.textContent=layout.collapse;
        heading.appendChild(caption('h2',key));
        if (buttons.length) {
          const controls=element('div');
          controls.append(...buttons,toggle);
          heading.appendChild(controls);
        } else heading.appendChild(toggle);
        const body=element('div',bodyId);
        region.append(heading,body);
        return {region,body};
      }
      const fields=section('fieldHeading','fieldFilterSection','fieldFilterBody','toggleFieldFilterPanel');
      const editor=element('div',null,'field-filter');
      const operator=element('select','fieldOperator');
      if (layout.operator) operator.setAttribute('aria-label',layout.operator);
      project(operator,slots,'operators');
      editor.append(element('select','fieldSelect'),operator);
      project(editor,slots,'fieldInputs');
      const apply=element('div',null,'field-actions');
      const clear=button('clearFieldFilters','link-button');
      clear.hidden=!!layout.hideClear;
      apply.append(button('applyFieldFilter',''),button('applyObservedFieldFilter',''),clear);
      editor.appendChild(apply);
      project(fields.body,slots,'beforeFields');
      fields.body.append(editor,element('div','activeFilters','active-filters'));
      const history=section('historyHeading','historySection','historyBody','toggleHistoryPanel');
      const sync=element('label',null,'history-sync');
      const code=element('input','historySyncId');
      code.type='text';
      code.autocomplete='off';
      sync.append(caption('span','historyCode'),code);
      project(history.body,slots,'beforeCode');
      history.body.appendChild(sync);
      project(history.body,slots,'afterCode');
      const actions=element('div',null,'history-actions');
      actions.append(button('copySyncId','link-button'),button('loadHistory','link-button'));
      project(actions,slots,'historyActions');
      const status=element('p','historyStatus','history-status');
      status.setAttribute('role','status');
      if (layout.waiting) status.textContent=layout.waiting;
      history.body.append(actions,status);
      project(history.body,slots,'historyFiles');
      history.body.appendChild(element('div','historyList','history-list'));
      const columns=section('columnsHeading',null,'columnPanelBody','toggleColumnPanel',
        [button('showCoreColumns','link-button'),button('showAllColumns','link-button')]);
      const find=element('label',null,'column-search');
      const field=element('input','columnSearch');
      field.type='search';
      if (layout.columnHint) field.placeholder=layout.columnHint;
      find.append(caption('span','findColumn'),field);
      columns.body.append(find,element('div','columnList','column-list'));
      const files=element('section'), list=element('div','downloadList','download-list');
      project(list,slots,'waitingFiles');
      files.append(caption('h2','downloadsHeading'),list);
      return [fields.region,history.region,columns.region,files];
    });
    install('catalogueTools',()=>{
      const modes=element('div','modes','segmented');
      modes.setAttribute('role','group');
      modes.setAttribute('aria-label',modeLabel);
      modes.append(button('centerMode','segment active'),button('tableMode','segment'));
      const find=element('label',null,'search-control');
      const text=element('span'), input=element('input','globalSearch');
      label(text,'search');
      input.type='search';
      input.autocomplete='off';
      input.placeholder=search;
      find.append(text,input);
      const restore=element('button','resetFilters','icon-button');
      restore.type='button';
      restore.title=reset;
      restore.setAttribute('aria-label',reset);
      restore.textContent='↺';
      const toggle=button('toggleSidePanel','text-button side-panel-toggle');
      toggle.setAttribute('aria-expanded','true');
      toggle.setAttribute('aria-controls','sidePanel');
      return [modes,find,restore,toggle,button('saveHistory'),button('exportCsv'),button('exportJson')];
    });
    install('catalogueCards',()=>{
      const list=element('div','cardList','card-list');
      list.tabIndex=-1;
      list.setAttribute('aria-label',cards);
      const actions=element('div','centerActions','center-actions');
      actions.append(button('loadMoreCards'));
      return [list,actions];
    });
    install('catalogueTable',()=>{
      const sort=element('div','customSortPanel','custom-sort-panel');
      const title=element('h2'), hint=element('p');
      label(title,'sortTitle');
      label(hint,'sortHint');
      const actions=element('div',null,'custom-sort-actions');
      actions.append(button('addSortLevel'),button('clearSortLevels'));
      sort.append(title,hint,element('div','customSortLevels'),actions);
      const wrap=element('div','tableWrap','table-wrap');
      const table=element('table','carTable');
      table.append(element('thead','tableHead'),element('tbody','tableBody'));
      const placeholder=element('div','emptyState','empty-state');
      placeholder.hidden=true;
      empty?.(placeholder);
      wrap.append(table,placeholder);
      return [sort,wrap];
    });
  }

  // Both offline apps use one control path. State is read at dispatch time:
  // switching datasets or restoring history may replace the current object.
  function catalogueElements(doc,extra=[],pagerId='tablePager') {
    const ids=[
      'dataMeta','globalSearch','resetFilters','clearCoreFilters','restoreCoreDefaults',
      'saveHistory','exportCsv','exportJson','pageSize','pageSizeToggle','pageSizeMenu','tableDisplayMode','applyPageSize',
      'tableRenderStatus','tableWrap','carTable','tableHead','tableBody','emptyState',
      'prevPage','nextPage','pageInfo','pageJump','goPage','fieldSelect','fieldOperator',
      'applyFieldFilter','applyObservedFieldFilter','clearFieldFilters','activeFilters',
      'showCoreColumns','showAllColumns','toggleColumnPanel','columnPanelBody','columnSearch',
      'columnList','sidePanel','toggleSidePanel','historySyncId','copySyncId','loadHistory',
      'historyStatus','historyList','toggleFieldFilterPanel','fieldFilterBody','toggleHistoryPanel',
      'historyBody','cardToolbar','centerActions','mobileFilterActions','saleScopeOnSale',
      'saleScopeAll','saleScopeSection','downloadList','centerMode','tableMode','filterCenter',
      'tableRegion','workspace','centerHero','coreConditionList','centerConditionList',
      'selectedTags','applyFilterRefresh','cardList','centerVisibleCount','mobileRestoreDefaults',
      'mobileViewResults','loadMoreCards','cardSortSelect','customSortLevels','addSortLevel',
      'clearSortLevels',...extra,
    ];
    const els=Object.fromEntries(ids.map(id=>[id,doc.getElementById(id)]));
    els.tablePager=doc.getElementById(pagerId);
    return els;
  }

  function bindCatalogue(doc, actions) {
    const byId=id=>doc.getElementById(id);
    const click=(id,action)=>byId(id)?.addEventListener('click',action);
    for (const mode of ['center','table']) click(mode+'Mode',()=>actions.mode(mode));
    for (const [id,scope] of [['saleScopeOnSale','onSale'],['saleScopeAll','all']]) {
      click(id,()=>actions.scope(scope));
    }
    bindSearch(byId('globalSearch'),actions.search);
    for (const id of ['resetFilters','mobileRestoreDefaults']) click(id,actions.reset);
    click('saveHistory',actions.save);
    if (actions.clearAll) click('clearAllFilters',actions.clearAll);
    click('clearCoreFilters',actions.clearCommon);
    click('restoreCoreDefaults',actions.resetCommon);
    click('applyFilterRefresh',actions.refresh);
    click('loadMoreCards',actions.more);
    click('exportCsv',actions.csv);
    click('exportJson',actions.json);
    byId('cardSortSelect')?.addEventListener('change',event=>actions.order(event.target.value));
  }

  // The query runs once per render. Cards, counts, table and export state
  // see the same set of variants even during inline filter edits.
  // A saved selection contains only market-scoped identities and checkbox
  // state. Always resolve those identities against the current inventory.
  function comparisonCart(keyOf) {
    let index = new Map();
    const items = new Map();
    const hasKey = id => typeof id === 'string' && id.length > 0 && index.get(id) != null;
    function restore(saved) {
      items.clear();
      if (!Array.isArray(saved)) return;
      for (const entry of saved) {
        if (!Array.isArray(entry) || entry.length !== 2) continue;
        const [id,checked] = entry;
        if (hasKey(id) && typeof checked === 'boolean' && !items.has(id)) items.set(id,checked);
      }
    }
    function inventory(rows, saved = [...items]) {
      index = uniqueIndex(rows,keyOf);
      restore(saved);
    }
    function include(id,on) {
      if (items.has(id)) items.set(id,!!on);
    }
    function move(id,delta) {
      const active = [...items.keys()].filter(key => items.get(key));
      const i = active.indexOf(id);
      if (i < 0 || ![-1,1].includes(delta) || !active[i+delta]) return;
      const other = active[i+delta];
      restore([...items].map(([key,on]) => [key===id ? other : key===other ? id : key,on]));
    }
    return {
      inventory, include, move,
      canPick: row => hasKey(keyOf(row)) && index.get(keyOf(row)) === row,
      add(id) { if (hasKey(id)) items.set(id,true); },
      remove: id => items.delete(id),
      has: id => items.has(id),
      all() { return [...items].map(([id,checked]) => ({id,checked,row:index.get(id)})); },
      snapshot: () => [...items],
      get size() { return items.size; }
    };
  }

  // Unknown is distinct from a reported absence. Compare the adapter's
  // actual comparable values, not the text of source links or UI controls.
  function comparisonMatrix(rows, groups, read) {
    const result=[];
    for (const group of groups) {
      const entries=[];
      for (const field of group.fields) {
        const values=rows.map(row=>read(row,field));
        if (!values.some(v=>v!=null && v!=='')) continue;
        const different=new Set(values.map(v=>v==null || v==='' ? null : v)).size>1;
        entries.push({field,values,different});
      }
      if (entries.length) result.push({label:group.label,entries});
    }
    return result;
  }

  // Adapters own identities, field groups, units, value formatting and links.
  function comparisonPage(doc, adapter) {
    const win=doc.defaultView, cart=comparisonCart(adapter.keyOf);
    const t=adapter.text, storageKey='cars.compare.v1.'+adapter.market;
    const edges=['bottom','right','top','left'];
    let edge='bottom', active=false, initialized=false, page, dock, badge, launcher;
    let nav, query, onlyDiff, highlight, chosen, count, panel, extra, status;
    let pushed=false, matrix=[], selected=[], returnTo, pendingClear=false;
    function el(tag,cls,content) {
      const element=nodeWithClass(doc,tag,cls);
      if (content!=null) element.textContent=content;
      return element;
    }
    function button(cls,caption,onClick,label) {
      const b=el('button',cls,caption);
      b.type='button';
      if (label) { b.setAttribute('aria-label',label); b.title=label; }
      b.addEventListener('click',onClick);
      return b;
    }
    function readLocal() {
      try { return JSON.parse(win.localStorage.getItem(storageKey)); }
      catch { return null; }
    }
    function save() {
      try { win.localStorage.setItem(storageKey,JSON.stringify({edge,items:cart.snapshot()})); }
      catch { /* In a restricted browser the current tab still works. */ }
    }
    function paintPick(b,id,name) {
      const on=cart.has(id), verb=on ? t('Added','已加入') : t('Compare','参与对比');
      b.setAttribute('aria-pressed',String(on));
      b.textContent=verb;
      const label=(on ? t('Remove from comparison','移出对比车') : verb)+' · '+name;
      b.setAttribute('aria-label',label);
      b.title=label;
    }
    const bindings=new WeakMap();
    function pick(row) {
      const id=adapter.keyOf(row), name=adapter.title(row);
      const b=button('cc-pick','',event=>{
        event.stopPropagation();
        if (!cart.canPick(row)) return;
        if (cart.has(id)) cart.remove(id); else cart.add(id);
        paintPick(b,id,name);
        changed();
      });
      b.dataset.comparePick='';
      b.disabled=!cart.canPick(row);
      b.hidden=!page;
      paintPick(b,id,name);
      if (b.disabled) b.title=t('No unique variant ID','无法唯一识别此车款');
      bindings.set(b,{id,name});
      return b;
    }
    function paintDock() {
      if (!dock) return;
      dock.hidden=!active;
      dock.dataset.edge=edge;
      badge.textContent=String(cart.size);
      launcher.textContent=t('Compare','对比车');
      dock.setAttribute('aria-label',t('Open comparison','打开对比车')+' · '+cart.size);
      dock.title=t('Open comparison','打开对比车')+' · '+cart.size;
      fitTableViewport(doc);
    }
    function changed(focus,keepChips=false) {
      pendingClear=false;
      save();
      paintDock();
      for (const b of doc.querySelectorAll?.('[data-compare-pick]') || []) {
        const binding=bindings.get(b);
        if (binding) paintPick(b,binding.id,binding.name);
      }
      adapter.changed?.(cart.size);
      if (page?.open) draw(focus,keepChips);
    }
    function option(value,label) {
      const opt=el('option','',label);
      opt.value=value;
      return opt;
    }
    function labeledCheck(label,on,cb) {
      const wrap=el('label','cc-check'), box=el('input','');
      box.type='checkbox';
      box.checked=on;
      box.addEventListener('change',()=>cb(box.checked));
      wrap.append(box,el('span','',label));
      return wrap;
    }
    function positionPicker() {
      const picker=el('select','cc-edge');
      picker.setAttribute('aria-label',t('Dock position','对比栏位置'));
      const labels=[t('Bottom','贴底'),t('Right','靠右'),t('Top','贴顶'),t('Left','靠左')];
      edges.forEach((key,i)=>picker.appendChild(option(key,labels[i])));
      picker.value=edge;
      picker.addEventListener('change',()=>{edge=picker.value;paintDock();save();});
      return picker;
    }
    function closePage(fromHistory=false) {
      if (!page?.open) return;
      page.close();
      if (!fromHistory && win.location.hash==='#compare') {
        if (pushed) win.history.back();
        else win.history.replaceState(win.history.state,'',win.location.pathname+win.location.search);
      }
      pushed=false;
      if (returnTo?.isConnected) returnTo.focus({preventScroll:true});
      panel.replaceChildren();
      matrix=[]; selected=[];
    }
    function openPage(fromHistory=false) {
      if (!active || !page || page.open) return;
      returnTo=doc.activeElement;
      if (!fromHistory && win.location.hash!=='#compare') {
        try {
          win.history.pushState(win.history.state,'','#compare');
          pushed=true;
        } catch { /* The dialog also works when URL changes are disabled. */ }
      }
      query.value=''; nav.value=''; onlyDiff.checked=false;
      pendingClear=false;
      page.showModal();
      draw();
      panel.scrollTop=0; panel.scrollLeft=0;
    }
    function navigate() {
      if (win.location.hash==='#compare') openPage(true);
      else closePage(true);
    }
    function mount() {
      if (!win || !doc.body || !doc.addEventListener) return;
      page=el('dialog','cc-page');
      if (typeof page.showModal!=='function') {page=null;return;}
      page.id='comparePage';
      page.setAttribute('aria-labelledby','compareTitle');
      dock=button('cc-dock','',()=>openPage());
      dock.id='compareDock';
      dock.setAttribute('aria-haspopup','dialog');
      dock.setAttribute('aria-controls',page.id);
      badge=el('strong','cc-badge');
      launcher=el('span','cc-launch');
      dock.append(el('span','cc-glyph'),launcher,badge,el('span','cc-chevron','›'));
      const mast=el('header','cc-mast');
      const back=button('cc-back','',()=>closePage());
      const title=el('h2','');
      title.id='compareTitle';
      count=el('span','cc-count');
      count.setAttribute('aria-live','polite');
      extra=el('div','cc-extra');
      mast.append(back,title,count,extra);
      chosen=el('div','cc-chosen');
      const tools=el('div','cc-tools');
      nav=el('select','cc-category');
      query=el('input','cc-search');
      query.type='search';
      query.addEventListener('input',paintTable);
      nav.addEventListener('change',paintTable);
      status=el('span','cc-total');
      status.setAttribute('role','status');
      panel=el('div','cc-scroll');
      panel.tabIndex=0;
      page.append(mast,chosen,tools,panel);
      page.addEventListener('cancel',event=>{event.preventDefault();closePage();});
      doc.body.append(dock,page);
      win.addEventListener('hashchange',navigate);
      function localize() {
        back.textContent='← '+t('Back','返回选车');
        title.textContent=t('Vehicle comparison','车型对比');
        chosen.setAttribute('aria-label',t('Saved variants','对比车中的车型'));
        nav.setAttribute('aria-label',t('Specification group','参数分类'));
        query.placeholder=t('Find a spec','搜索参数');
        query.setAttribute('aria-label',query.placeholder);
        const diff=labeledCheck(t('Differences only','只看差异'),!!onlyDiff?.checked,paintTable);
        const mark=labeledCheck(t('Highlight differences','高亮差异'),highlight?.checked??true,paintTable);
        onlyDiff=diff.firstChild;
        highlight=mark.firstChild;
        tools.replaceChildren(nav,query,diff,mark,positionPicker(),status);
      }
      return localize;
    }
    let localize;
    function draw(focus,keepChips=false) {
      const all=cart.all();
      selected=all.filter(item=>item.checked);
      count.textContent=t('Showing','已勾选')+' '+selected.length+' / '+all.length;
      const allOn=selected.length===all.length;
      // Keep the active checkbox mounted when its column disappears.
      // This preserves keyboard focus and the chip rail's scroll position.
      const scroll=chosen.scrollLeft;
      if (!keepChips) {
        chosen.replaceChildren();
        for (const [i,{id,row,checked}] of all.entries()) {
          const chip=el('div','cc-chip');
          const name=adapter.title(row);
          const label=labeledCheck(name,checked,on=>{
            cart.include(id,on);
            changed(null,true);
          });
          label.title=name;
          const remove=button('cc-remove','×',()=>{
            cart.remove(id);
            changed(Math.min(i,all.length-2));
          },t('Remove','移除')+' · '+name);
          chip.append(label,remove);
          chosen.appendChild(chip);
        }
        if (all.length) {
          chosen.appendChild(button('cc-link cc-toggle-all','',()=>{
            const on=selected.length!==all.length;
            for (const item of all) cart.include(item.id,on);
            changed(null,true);
          }));
          const clear=button('cc-link cc-clear','',()=>{
            if (!pendingClear) {pendingClear=true;clear.textContent=t('Confirm clear','确认清空');return;}
            for (const item of all) cart.remove(item.id);
            changed(-1);
          });
          chosen.appendChild(clear);
        }
      }
      const checks=chosen.querySelectorAll('input');
      if (all.length) {
        checks.forEach((box,i)=>{box.checked=all[i].checked;});
        chosen.querySelector('.cc-toggle-all').textContent=allOn?t('Uncheck all','全不选'):t('Select all','全选');
        chosen.querySelector('.cc-clear').textContent=t('Clear list','清空对比车');
      }
      chosen.scrollLeft=scroll;
      extra.replaceChildren();
      const rows=selected.map(item=>item.row);
      const link=adapter.extra?.(rows);
      if (link) extra.appendChild(link);
      matrix=rows.length ? comparisonMatrix(rows,adapter.groups(rows),adapter.read) : [];
      const section=nav.value;
      nav.replaceChildren(option('',t('All specs','全部参数')));
      for (const group of matrix) nav.appendChild(option(group.label,group.label));
      nav.value=matrix.some(group=>group.label===section)?section:'';
      onlyDiff.disabled=highlight.disabled=rows.length<2;
      query.disabled=nav.disabled=!rows.length;
      paintTable();
      if (focus!=null) (checks[focus]||page.querySelector('.cc-back')).focus({preventScroll:true});
    }
    function paintTable(event) {
      const term=query.value.trim().toLocaleLowerCase();
      const changes=onlyDiff.checked && selected.length>1;
      const table=el('table','cc-matrix'), head=el('thead',''), row=el('tr','');
      table.style.setProperty('--cc-cars',String(selected.length));
      const label=el('th','cc-corner',t('Spec','参数项目'));
      label.scope='col';
      row.appendChild(label);
      for (const [i,{id,row:item}] of selected.entries()) {
        const th=el('th','cc-variant');
        th.scope='col';
        const name=adapter.title(item);
        const controls=el('div','cc-actions');
        const price=adapter.price?.(item);
        if (price) controls.appendChild(el('strong','',price));
        for (const delta of [-1,1]) {
          const b=button('cc-shift',delta<0?'←':'→',()=>{
            cart.move(id,delta);
            changed();
            const next=panel.querySelectorAll('th.cc-variant')[i+delta];
            next?.scrollIntoView({block:'nearest',inline:'nearest'});
            next?.querySelector('.cc-shift:not(:disabled)')?.focus({preventScroll:true});
          },(delta<0?t('Move left','左移'):t('Move right','右移'))+' · '+name);
          b.disabled=i+delta<0 || i+delta>=selected.length;
          controls.appendChild(b);
        }
        th.append(el('div','cc-name',name),controls);
        if (adapter.sources) th.appendChild(adapter.sources(item));
        row.appendChild(th);
      }
      head.appendChild(row);
      table.appendChild(head);
      let total=0;
      for (const group of matrix) {
        if (nav.value && nav.value!==group.label) continue;
        const body=el('tbody','');
        for (const {field,values,different} of group.entries) {
          if (changes && !different) continue;
          if (term && !field.label.toLocaleLowerCase().includes(term)) continue;
          if (!body.children.length) {
            const tr=el('tr','cc-group');
            const heading=el('th','',group.label);
            heading.colSpan=selected.length+1;
            heading.scope='rowgroup';
            tr.appendChild(heading);
            body.appendChild(tr);
          }
          const tr=el('tr',different && highlight.checked ? 'cc-different' : '');
          const name=el('th','',field.label);
          name.scope='row';
          tr.appendChild(name);
          for (const [i,value] of values.entries()) {
            const td=value==null || value==='' ? el('td','cc-unknown','—') :
              adapter.cell?.(selected[i].row,field,value) || el('td','',value);
            tr.appendChild(td);
          }
          total++;
          body.appendChild(tr);
        }
        if (body.children.length) table.appendChild(body);
      }
      status.textContent=total+' '+t('specs','项参数');
      const left=panel.scrollLeft, top=event ? 0 : panel.scrollTop;
      panel.replaceChildren();
      if (total) panel.appendChild(table);
      else {
        const message = !cart.size ? t('No cars saved. Choose Compare on a variant.','对比车还是空的。展开车系，点击车型旁的“参与对比”。') :
          !selected.length ? t('Check a vehicle above to display it.','勾选上方车型即可恢复对比。') :
          t('No matching specifications.','当前条件下没有匹配的参数。');
        const blank=el('div','cc-empty',message);
        blank.appendChild(button('cc-back',!cart.size?t('Choose vehicles','去选车'):t('Reset view','恢复显示'),()=>{
          if (!cart.size) {closePage();return;}
          query.value=nav.value=''; onlyDiff.checked=false;
          if (!selected.length) for (const item of cart.all()) cart.include(item.id,true);
          changed(0);
        }));
        panel.appendChild(blank);
      }
      panel.scrollLeft=left;
      panel.scrollTop=top;
    }
    function refresh(rows,visible=true) {
      if (visible && !initialized) {
        const saved=readLocal();
        if (edges.includes(saved?.edge)) edge=saved.edge;
        cart.inventory(rows,saved?.items);
        initialized=true;
        localize=mount();
      } else if (visible) cart.inventory(rows);
      active=visible;
      if (!active) closePage();
      localize?.();
      paintDock();
      if (active && page?.open) { pendingClear=false; draw(); }
      else if (active && win?.location?.hash==='#compare') openPage(true);
    }
    return {pick,refresh,open:()=>openPage(),get size(){return cart.size;}};
  }

  function catalogueApp(adapter) {
    function render(edit) {
      adapter.prepare?.();
      const {exact,review=[],gaps=[]}=adapter.query();
      adapter.receive?.(exact,review,gaps);
      const groups=adapter.group(exact);
      const {columns,keepHeader=false}=adapter.columns(exact,edit);
      adapter.overview(exact,groups,columns);
      const table=adapter.tableMode();
      if (!table || adapter.bothViews) adapter.cards(groups);
      if (table || adapter.bothViews) adapter.table(exact,columns,keepHeader);
      adapter.finish?.();
    }
    function redraw() {
      adapter.configure?.();
      adapter.layout();
      adapter.filters();
      adapter.history();
      adapter.columnsPanel();
      adapter.sort();
      render(false);
      adapter.afterRedraw?.();
    }
    return {render,redraw};
  }

  const observedViewports = new WeakSet();
  function fitTableViewport(doc) {
    const shell = doc?.querySelector?.('.app-shell');
    const win = doc?.defaultView;
    if (!shell || !shell.style?.setProperty || !win) return null;
    const topbar = doc.querySelector?.('.topbar');
    const topPos = topbar && win.getComputedStyle ? win.getComputedStyle(topbar).position : 'sticky';
    const topH = topbar && (topPos === 'sticky' || topPos === 'fixed')
      ? Math.ceil(topbar.getBoundingClientRect?.().height || 0) : 0;
    const region = doc.querySelector?.('.table-region');
    const pager = doc.querySelector?.('.table-region > .pager');
    let pagerH = 0;
    if (pager && !pager.hidden) {
      const rect = pager.getBoundingClientRect?.();
      if (rect && rect.height > 0) {
        const marginTop = win.getComputedStyle ? parseFloat(win.getComputedStyle(pager).marginTop) || 0 : 4;
        pagerH = Math.ceil(rect.height + marginTop);
      }
    }
    const ws = doc.querySelector?.('.workspace');
    const rawPad = ws && win.getComputedStyle ? Math.ceil(parseFloat(win.getComputedStyle(ws).paddingBottom) || 0) : 12;
    const padBottom = Math.min(Math.max(rawPad, 8), 24);
    const below = pagerH + padBottom + 2;
    shell.style.setProperty('--topbar-height', topH + 'px');
    shell.style.setProperty('--table-below', below + 'px');
    shell.style.setProperty('--workspace-bottom', padBottom + 4 + 'px');
    region?.style?.setProperty?.('--table-below', below + 'px');
    region?.style?.setProperty?.('--pager-space', '0px');
    return { topbarHeight: topH, tableBelow: below };
  }

  function observeTableViewport(doc) {
    if (!doc || observedViewports.has(doc)) return;
    const win = doc.defaultView;
    if (!win) return;
    observedViewports.add(doc);
    const sync = () => fitTableViewport(doc);
    win.addEventListener?.('resize', sync);
    if (typeof win.ResizeObserver === 'function') {
      const ro = new win.ResizeObserver(sync);
      for (const sel of ['.topbar', '.table-region > .pager']) {
        const node = doc.querySelector?.(sel);
        if (node) ro.observe(node);
      }
    }
    sync();
  }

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
[data-catalogue-layout] .workspace > .scope-note:not([hidden]) { display:block; grid-column:1/-1; margin:0; }
[data-catalogue-layout] .center-choice-options label:has(input:disabled) {
  color:var(--muted); opacity:0.65; cursor:not-allowed;
}
[data-catalogue-layout] .center-choice-options input:disabled { cursor:not-allowed; }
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
[data-catalogue-layout] .table-region { display:flex; flex-direction:column; }
[data-catalogue-layout] .table-wrap {
  height:calc(100vh - var(--topbar-height, 64px) - var(--table-below, 46px));
  height:calc(100dvh - var(--topbar-height, 64px) - var(--table-below, 46px));
  min-height:360px;
}
body:has([data-catalogue-layout] .workspace.mode-table),
body:has([data-catalogue-layout] .workspace.mode-table):has(.cc-dock[data-edge="bottom"]) { padding-bottom:0; }
[data-catalogue-layout] .page-size-control {
  position:relative; display:flex; align-items:center; gap:6px; flex:1 1 190px;
  min-height:36px; padding:0 6px 0 10px; border:1px solid var(--border);
  border-radius:6px; background:var(--surface); color:var(--muted); font-size:12px; font-weight:650;
}
[data-catalogue-layout] .page-size-control > label {
  border:0; padding:0; min-height:0; background:transparent; flex:1 1 auto; white-space:nowrap;
}
[data-catalogue-layout] .page-size-control > #pageSize { width:68px; text-align:right; }
[data-catalogue-layout] .page-size-toggle {
  flex:none; width:24px; height:26px; min-height:26px; padding:0; border:1px solid var(--border);
  border-radius:4px; background:var(--surface-soft); color:var(--text); font-size:12px; line-height:1;
}
[data-catalogue-layout] .page-size-toggle:disabled { opacity:0.45; cursor:not-allowed; }
[data-catalogue-layout] .page-size-menu {
  position:absolute; right:0; top:calc(100% + 4px); z-index:40; min-width:96px;
  display:grid; gap:2px; padding:4px; border:1px solid var(--border); border-radius:6px;
  background:var(--surface); box-shadow:0 8px 20px rgba(23,32,38,0.14);
}
[data-catalogue-layout] .page-size-menu[hidden] { display:none; }
[data-catalogue-layout] .page-size-option {
  border:0; border-radius:4px; padding:5px 10px; text-align:right; background:transparent;
  color:var(--text); font-size:13px; font-weight:600; font-variant-numeric:tabular-nums;
}
[data-catalogue-layout] .page-size-option:hover,
[data-catalogue-layout] .page-size-option[aria-selected="true"] {
  background:var(--accent-soft); color:var(--accent-strong);
}
[data-catalogue-layout] .column-major-heading { display:flex; align-items:center; gap:6px; }
[data-catalogue-layout] .column-major-heading > .column-group-title { cursor:pointer; }
[data-catalogue-layout] .column-group-toggle {
  flex:none; margin:0; accent-color:var(--accent); cursor:pointer; vertical-align:middle;
}
[data-catalogue-layout] .column-minor-group > summary .column-group-toggle,
[data-catalogue-layout] .column-family > summary .column-group-toggle,
[data-catalogue-layout] .charging-group > summary .column-group-toggle { margin:0 6px 0 2px; }
[data-catalogue-layout] .column-group-title { min-width:0; }
[data-catalogue-layout] .column-minor-group > summary .column-group-title,
[data-catalogue-layout] .column-family > summary .column-group-title,
[data-catalogue-layout] .charging-group > summary .column-group-title {
  display:inline-flex; flex-wrap:wrap; align-items:baseline; gap:0 5px; vertical-align:middle;
}
@media (min-width:981px) {
  [data-catalogue-layout] .workspace.mode-table .side-panel {
    position:sticky;
    top:calc(var(--topbar-height, 64px) + 4px);
    max-height:calc(100vh - var(--topbar-height, 64px) - var(--workspace-bottom, 16px));
    max-height:calc(100dvh - var(--topbar-height, 64px) - var(--workspace-bottom, 16px));
    overflow-y:auto;
    align-self:start;
    overscroll-behavior:contain;
  }
}
@media (max-width:980px) {
  [data-catalogue-layout] .table-wrap {
    height:calc(100vh - var(--table-below, 46px));
    height:calc(100dvh - var(--table-below, 46px));
  }
}
@media (max-width:640px) {
  [data-catalogue-layout] .page-size-control { min-height:44px; }
  [data-catalogue-layout] .page-size-toggle { width:36px; height:36px; min-height:36px; font-size:15px; }
  [data-catalogue-layout] .page-size-option { min-height:40px; font-size:15px; }
}
@media (min-width:721px) {
  [data-catalogue-layout] .center-filters > section { padding:7px 10px; margin-bottom:0; }
  [data-catalogue-layout] .center-section-header { margin-bottom:5px; gap:6px; }
  [data-catalogue-layout] #centerConditionList { display:block; column-width:290px; column-gap:10px; font-size:12px; }
  [data-catalogue-layout] #centerConditionList > .condition-major-group {
    display:inline-block; vertical-align:top; break-inside:avoid-column; width:100%;
    margin:0 0 4px; padding:0 0 4px; border:0; border-bottom:1px solid var(--border);
    border-radius:0; background:transparent; box-shadow:none;
  }
  [data-catalogue-layout] #centerConditionList > .condition-major-group:last-child { margin-bottom:0; padding-bottom:0; border-bottom:0; }
  [data-catalogue-layout] #centerConditionList > .condition-major-group > h3 { margin:0 0 3px; font-size:12px; line-height:1.3; }
  [data-catalogue-layout] #centerConditionList .condition-minor-group {
    display:inline-flex; flex-wrap:wrap; align-items:center; gap:3px 4px;
    min-width:0; max-width:100%; padding:0; margin:0 8px 3px 0; border:0; vertical-align:top;
  }
  [data-catalogue-layout] #centerConditionList .condition-minor-group:last-child { margin-bottom:0; }
  [data-catalogue-layout] #centerConditionList .condition-minor-group > h4 {
    margin:0 2px 0 0; font-size:11px; font-weight:600; line-height:1.3; color:var(--muted); white-space:nowrap;
  }
  [data-catalogue-layout] #centerConditionList .center-condition-item {
    display:inline-flex; align-items:center; max-width:100%; flex-wrap:wrap; margin:0; gap:3px; font-size:12px;
  }
  [data-catalogue-layout] #centerConditionList .center-condition-item > span { font-size:11.5px; color:var(--muted); }
  [data-catalogue-layout] #centerConditionList .center-condition-item label {
    min-height:23px; padding:2px 5px; font-size:12px; line-height:1.25; gap:3px;
  }
  [data-catalogue-layout] #centerConditionList .center-choice-options { display:contents; }
  [data-catalogue-layout] #centerConditionList .center-range-inputs { gap:3px; }
  [data-catalogue-layout] #centerConditionList .center-range-inputs input {
    width:58px; min-height:23px; padding:2px 4px; font-size:12px;
  }
  [data-catalogue-layout] #centerConditionList :is(h3, h4, label) small[lang] {
    display:inline; margin:0 0 0 4px; font-size:11px;
  }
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
[data-catalogue-layout] input[type=number][data-range-side] { appearance:auto; font-variant-numeric:tabular-nums; }
[data-catalogue-layout] input[type=number][data-range-side]::-webkit-inner-spin-button { opacity:1; cursor:pointer; }
`;
    doc.head.appendChild(sheet);
    shell.dataset.catalogueLayout = 'shared';
    observeTableViewport(doc);
  }

  return {
    DEFAULT_PAGE_SIZE, DEFAULT_PAGE_SIZES, stepPageSize,
    delimitedCell, csvText, download, bindGrid, arrangeColumns, groupHeaders, measureHeader, renderRows,
    applyGridPlan, applyHeaderWidths, columnHeaders, renderGrid, verifyAsset, verifiedParts, verifiedRanges,
    textPixels, quantile, packLines, columnSamples, compactColumn, tablePlan, setCellWidth, fitScrollBoxes,
    fitTableViewport,
    filterPriority, enforceRequired, requiredFilterControls, mergeSaved,
    pageWindow, renderPager, bindPager, bindSearch, renderSidebar, renderView, bindPanel,
    columnTree, renderHistory, renderSortEditor, placePopup,
    filterLayout, DEFAULT_EXCLUDED_COLUMN_KEYS, defaultVisibleColumns,
    SERIES_CARD_FIELD_KEYS, SERIES_CARD_EXCLUDED_KEYS, seriesCardLayout,
    clearCatalogueFilters, scopeInventory, choiceControls, energyControls, renderFilterGroups, mountCatalogue,
    catalogueShell, catalogueElements, bindCatalogue, catalogueApp, vehicleFields, evidenceCatalogue, evidencePanel,
    comparisonCart, comparisonMatrix, comparisonPage,
    buildInventory, belowRangeLimit, choiceCounts, coverageProfile,
    activateFilterTab, bindFilterTabs, updateFilterBadges,
    representativeStep, rangeBoundText, normalizeRangeBounds, rangeControls,
    monthIndex, listingMonths, inListingWindow, gridBounds,
    groupEvidence, hasConflict, agreedReading, resolveAvailability, uniqueIndex,
    precisionRefines, normalizeRangeSpacing, normalizeTransmission, transmissionRefines, sameHorsepowerUnit,
    resolveEvidence, evidenceVerdict, reportsByField, dateInInterval, readingOutcome, countOutcomes,
    validSheet, sheetColumn, decodeSheets, bindColumns, specificationDetails,
    detailReadings, reviewIssues, issueBlock, variantDetails, seriesCard, seriesTitle, seriesRangeText, seriesSummary, variantRow,
    withinBounds, assessConditions, partitionMatches,
    subsetCounts, populatedFields, countReportedFields, fieldCoverage, sourceCoverage, rankedWindow,
    compareByValue, groupRows, sortRows,
    splitEnumList, enumMembers, gradedMembers, enumSetKey, matchesEnum, matchesAllChoices,
  };
})();
