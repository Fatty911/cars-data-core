const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = vm.runInNewContext(fs.readFileSync('catalogue.js', 'utf8') + '\nCarsCore');

test('comparison membership is independent of active columns, saved filters and list order',()=>{
  const all=['a','b','c','d','e'].map(id=>({id,title:'shared series'}));
  const cart=core.comparisonCart(row=>row.id);
  cart.inventory(all);
  for (const car of all) cart.add(car.id);
  cart.add('a');
  cart.add('missing');
  assert.equal(cart.size,5);
  cart.include('b',false);
  cart.move('c',-1);
  const ids=()=>Array.from(cart.all().filter(x=>x.checked),x=>x.id);
  assert.deepEqual(ids(),['c','a','d','e']);
  assert.ok(cart.has('b'));
  const saved=JSON.parse(JSON.stringify(cart.snapshot()));
  cart.inventory([...all].reverse(),saved);
  assert.equal(cart.all()[0].row,all[2]);
  assert.deepEqual(ids(),['c','a','d','e']);
  cart.include('b',true);
  assert.deepEqual(ids(),['c','b','a','d','e']);
  cart.remove('c');
  assert.ok(!cart.has('c'));
  assert.equal(saved[1][1],false);
  for (const item of cart.all()) cart.include(item.id,false);
  assert.deepEqual(ids(),[]);
  assert.equal(cart.size,4);
});

test('comparison accepts only current unambiguous inventory identities',()=>{
  const cart=core.comparisonCart(row=>row.id);
  const a={id:'one'}, b={id:'two'}, duplicate={id:'two'}, next={id:'one'};
  cart.inventory([a,b], [['one',false],['one',true],['two',true],null,['bad'],['',true]]);
  assert.equal(cart.size,2);
  cart.inventory([next,b,duplicate,{id:''}]);
  assert.equal(cart.size,1);
  assert.equal(cart.all()[0].row,next);
  assert.equal(cart.all()[0].checked,false);
  assert.ok(cart.canPick(next));
  assert.ok(!cart.canPick(a) && !cart.canPick(b) && !cart.canPick(duplicate));
  cart.inventory([next],{one:true});
  assert.equal(cart.size,0);
  cart.inventory([next],[['one','false']]);
  assert.equal(cart.size,0);
});

test('comparison groups ignore empty fields and distinguish unknown, absence, options and real zeros',()=>{
  const rows=[{price:0,roof:'optional',a:'no'},{price:0,roof:'standard'}];
  const groups=[{label:'empty',fields:['none']},{label:'equipment',fields:['price','roof','a','missing']}];
  const read=(row,field)=>row[field];
  const table=core.comparisonMatrix(rows,groups,read);
  assert.equal(table.length,1);
  assert.equal(table[0].label,'equipment');
  assert.deepEqual(Array.from(table[0].entries,item=>[item.field,item.different]),
    [['price',false],['roof',true],['a',true]]);
  const single=core.comparisonMatrix(rows.slice(0,1),groups,read);
  assert.ok(single.every(group=>group.entries.every(item=>!item.different)));
  assert.equal(core.comparisonMatrix([],groups,read).length,0);
});

test('clear all releases preset limits and sale scope without dropping presentation settings',()=>{
  const data=Object.freeze([0,1,2,3,4]);
  const subset=state=>core.scopeInventory(data,state,x=>x>0,[
    ['gear',x=>x%2===0],['class',x=>x>2]
  ]);
  const saved=Object.freeze({saleScope:'onSale',filters:{flag:true},q:'x',pageSize:20});
  const state={...saved};
  const active=subset(state);
  assert.deepEqual([...active.rows],[4]);
  assert.deepEqual(Array.from(active.steps,x=>[x.key,x.removed,x.count]),
    [['onSale',1,4],['gear',2,2],['class',1,1]]);
  core.clearCatalogueFilters(state,{q:'',filters:{}});
  assert.equal(state.saleScope,'all');
  assert.equal(state.q,'');
  assert.deepEqual(state.filters,{});
  assert.equal(state.pageSize,20);
  assert.equal(saved.filters.flag,true);
  assert.deepEqual([...subset(JSON.parse(JSON.stringify(state))).rows],[0,1,2,3,4]);
  state.saleScope='onSale';
  assert.deepEqual([...subset(state).rows],[1,2,3,4]);
  assert.deepEqual([...subset(saved).rows],[4]);
  const registrations={saleScope:null,q:'test'};
  core.clearCatalogueFilters(registrations,{q:''});
  assert.deepEqual(registrations,{saleScope:null,q:''});
});

test('required rules and condition priorities cannot be downgraded by aliases or saved filters',()=>{
  const previous=Object.freeze({a:false,b:true});
  const restored=core.enforceRequired(previous,['a'],()=>true);
  assert.equal(restored.a,true);
  assert.equal(restored.b,true);
  assert.equal(previous.a,false);
  const keys=core.filterPriority(['a'],['b','c'],role=>[role,'alias']);
  assert.deepEqual({...keys.get('alias')},{tier:0,index:0,role:'a'});
  assert.deepEqual({...keys.get('c')},{tier:1,index:1,role:'c'});
  assert.deepEqual(Array.from(core.mergeSaved([1,1,2],[2,3,3],v=>v)),[1,1,2,3]);
});

test('required controls protect the same keys during restore, editing and bulk removal', () => {
  const doc = {createElement: control};
  const controls = core.requiredFilterControls(['a', 'b'], {
    ruleFor: key => key === 'a' ? true : {values: ['x', 'y']},
    title: (key, fixed) => (fixed ? 'keep ' : 'remove ') + key,
  });
  const saved = Object.freeze({a: false, b: null, c: 1});
  const filters = controls.enforce(saved);
  assert.deepEqual({...filters}, {a: true, b: {values: ['x', 'y']}, c: 1});
  assert.equal(controls.relax(filters, ['a', 'b', 'unknown']), filters);
  const next = controls.relax(filters, ['a', 'c', 'c']);
  assert.deepEqual({...next}, {a: true, b: filters.b});
  assert.equal(filters.c, 1);

  const check = {type: 'checkbox', checked: false};
  assert.equal(controls.lock(check, 'a'), true);
  assert.ok(check.checked && check.disabled);
  assert.equal(check.title, 'keep a');
  const button = control('button');
  controls.lock(button, 'b');
  assert.equal(button.disabled, true);
  assert.equal(button['aria-label'], 'keep b');
  const free = {type: 'checkbox', checked: false};
  assert.equal(controls.lock(free, 'c'), false);
  assert.deepEqual(free, {type: 'checkbox', checked: false});

  const removed = [];
  const tag = key => controls.tag(doc, key, (node, id, fixed) => {
    node.textContent = id + (fixed ? '*' : '');
  }, id => removed.push(id));
  const fixed = tag('a'), removable = tag('c');
  assert.equal(fixed.tag, 'span');
  assert.equal(fixed.textContent, 'a*');
  assert.equal(removable.tag, 'button');
  assert.equal(removable.title, 'remove c');
  fixed.fire('click');
  removable.fire('click');
  assert.deepEqual(removed, ['c']);
  const other = core.requiredFilterControls([], {ruleFor: () => assert.fail()});
  assert.equal(other.isRequired('a'), false);
  assert.deepEqual({...other.relax(filters, ['a', 'b'])}, {c: 1});
});

test('table measurements preserve sparse inputs, numeric columns and long list order',()=>{
  const sample=Array.from({length:10},(_,i)=>({title:'model',code:'123',list:'one\ntwo\nthree\nfour\nfive',note:i?'':'many'}));
  const opts={identity:'title',numeric:k=>k==='code',read:(r,k)=>r[k]?{text:r[k],minLines:k==='code'?8:0}:null,
    grid:(k,text,scale)=>k==='list'?core.packLines(text.split('\n'),{scale,short:()=>true}):null};
  const keys=Object.keys(sample[0]);
  const plan=core.tablePlan(keys,sample,1200,opts);
  assert.ok(plan.spacious && plan.fitContent && plan.denseColumns.has('list'));
  assert.ok(!plan.denseColumns.has('code') && plan.hasGrid.list);
  assert.equal(core.tablePlan(keys,sample,410,opts).gridCols.list,2);
  assert.equal(core.textPixels('aΩ'),20.2);
  assert.equal(core.quantile([3,1],.5),3);
  assert.equal(core.quantile([],1),0);
  const items=['a','b','long','c','d','e'];
  const group=core.packLines(items,{maxCols:3,short:s=>s!=='long'});
  assert.deepEqual(Array.from(group.lines.flat()),items);
  assert.equal(group.cols,3);
  const td={style:{},dataset:{fieldSource:'source'},getBoundingClientRect:()=>({top:0,height:110})};
  core.setCellWidth(td,95);
  assert.equal(td.style.maxWidth,'95px');
  const box={style:{},parentNode:td,scrollHeight:500,clientHeight:50,getBoundingClientRect:()=>({top:4,height:50})};
  core.fitScrollBoxes({getBoundingClientRect(){},children:[{querySelectorAll:()=>[box]}]});
  assert.equal(box.style.maxHeight,'85px');
});

test('specification binding rejects drift, cross-year matches and ambiguous data', () => {
  const digest='a'.repeat(64), shape=[['A','1'],['B','2']];
  const sheet=[digest,shape,[['base','same'],['A only',['1','']],['B only',['','2']]]];
  assert.ok(core.validSheet(sheet,digest,shape));
  assert.ok(!core.validSheet(sheet,digest,shape.slice().reverse()));
  assert.ok(!core.validSheet(sheet,'b'.repeat(64),shape));
  assert.ok(!core.validSheet([digest,shape,[['x',['1']]]],digest,shape));
  assert.equal(JSON.stringify(core.sheetColumn(sheet[2],1)),JSON.stringify([['base','same'],['B only','2']]));
  const a={}, b={dated:true}, candidates=r=>r.cols, adapter={direct:()=>null, candidates,
    scope:r=>r.year, preferred:item=>item.dated};
  assert.equal(core.bindColumns([{year:1,cols:[a]},{year:2,cols:[a]}],adapter).length,0);
  assert.equal(core.bindColumns([{year:1,cols:[a,b]}],adapter)[0][1],b);
  const direct={year:1,verified:a};
  const choices=core.bindColumns([direct,{year:2,cols:[a]},{year:3,cols:[a]}],
    {...adapter,direct:row=>row.verified});
  assert.equal(choices.length,1);
  assert.equal(choices[0][0],direct);
  assert.equal(choices[0][1],a);
});

test('supplemental sheets require an explicit successful digest verification',async()=>{
  const {gzipSync}=require('node:zlib');
  const api=vm.runInNewContext(fs.readFileSync('catalogue.js','utf8')+'\nCarsCore',
    {atob,Blob,DecompressionStream,TextDecoder});
  const packed={sha256:'a'.repeat(64),gzip:gzipSync('{"x":1}').toString('base64')};
  for(const result of [false,undefined,null,0,'','ok']) {
    await assert.rejects(api.decodeSheets(packed,async()=>result),/Invalid specification digest/);
  }
  await assert.rejects(api.decodeSheets(packed,async()=>true,{maxBytes:2}),/exceeds limit/);
  assert.equal((await api.decodeSheets(packed,async()=>true)).x,1);
});

test('local source rules and comparable readings retain their separate scopes', () => {
  const reports=[{origin:'x',values:{v:2}},{origin:'y',values:{v:2,extra:1}}];
  const map=core.reportsByField(reports,r=>r.values,k=>k==='v');
  const opts={identity:r=>r.values.v,scope:()=>'same',source:r=>r.origin};
  assert.equal(map.size,1);
  assert.equal(core.evidenceVerdict(map.get('v'),opts),'agreed');
  assert.equal(core.evidenceVerdict(reports,{...opts,source:()=>1}),'');
  assert.equal(core.evidenceVerdict(reports,{...opts,scope:r=>r.origin}),'pending');
  assert.ok(!core.dateInInterval('2027-02-29','2027-02-01','2027-03-31'));
  assert.ok(core.dateInInterval('2028-02-29','2028-02-01','2028-02-29'));
  assert.equal(core.readingOutcome({missing:true,comparable:true}),'');
  const outcomes=[{equal:true},{missing:true,allowFill:true},{comparable:true},{}];
  assert.deepEqual({...core.countOutcomes(outcomes,core.readingOutcome)}, {matched:1,filled:1,differences:1});
});

test('sheet search is lazy and never inserts HTML', () => {
  const doc={createElement:tag=>({tag,children:[],appendChild(n){this.children.push(n)},
    setAttribute(k,v){this[k]=v},addEventListener(key,fn){this[key]=fn}})};
  const detail=core.specificationDetails(doc,[['Trim','<img>'],['Color','Blue']],
    {caption:'Sheet',placeholder:'Find',label:'Search',normalize:s=>s.toLowerCase()});
  assert.equal(detail.children.length,1);
  detail.open=true; detail.toggle(); detail.toggle();
  assert.equal(detail.children.length,3);
  const [,input,list]=detail.children;
  assert.equal(list.children[1].textContent,'<img>');
  input.value='blue';input.input();
  assert.deepEqual(list.children.map(n=>n.hidden),[true,true,false,false]);
});

test('details display one reading per value and scope and retain its reports', () => {
  const options = {identity:r=>r.value, scope:r=>r.cycle, source:r=>r.source};
  const a={value:0,cycle:'same',source:'x'}, b={...a,source:'y'}, c={...a,value:1,source:'z'};
  const matches=core.detailReadings([a,b],options);
  assert.equal(matches.values.length,1);
  assert.deepEqual(Array.from(matches.values[0].reports),[a,b]);
  assert.equal(matches.warning,'');
  assert.equal(matches.verdict,'agreed');
  const conflict=core.detailReadings([a,b,c],options);
  assert.equal(conflict.warning,'conflict');
  assert.deepEqual(Array.from(conflict.values,v=>v.first),[a,c]);
  const separate=core.detailReadings([a,{...b,cycle:'other'}],options);
  assert.equal(separate.warning,'pending');
  assert.equal(separate.values.length,2);
  const keys=['agreed','matched','differences','pending','filled','conflict',''];
  assert.deepEqual(Array.from(core.reviewIssues(keys,x=>x)),['differences','conflict']);
});

test('resolveEvidence applies shared OEM and media-source precedence across markets', () => {
  const opts = {
    identity: r => r.value,
    scope: r => r.scope ?? 'same',
    source: r => r.source,
    isOem: r => r.oem === true,
  };
  // 1. OEM + >=1 agreeing media overrides dissenting media (e.g. mirror memory: OEM + 2 portals vs 1 portal)
  const oemMedia = core.resolveEvidence([
    {source: 'portalA', value: true},
    {source: 'portalB', value: true},
    {source: 'oem', value: true, oem: true},
    {source: 'portalC', value: false},
  ], opts);
  assert.equal(oemMedia.status, 'oem_media');
  assert.equal(oemMedia.resolved, true);
  assert.equal(oemMedia.key, true);
  assert.deepEqual([...oemMedia.oemSources], ['oem']);
  assert.deepEqual([...oemMedia.mediaSources], ['portalA', 'portalB']);
  assert.deepEqual([...oemMedia.dissentingMedia], ['portalC']);
  assert.equal(oemMedia.winning.length, 3);
  assert.equal(oemMedia.rejected.length, 1);
  assert.equal(oemMedia.singleSource, null);
  // Even 1 agreeing media site + OEM beats 2 dissenting media sites.
  const oemOneMedia = core.resolveEvidence([
    {source: 'oem', value: 0, oem: true},
    {source: 'portalA', value: 0},
    {source: 'portalB', value: 1},
    {source: 'portalC', value: 1},
  ], opts);
  assert.equal(oemOneMedia.status, 'oem_media');
  assert.equal(oemOneMedia.key, 0);
  assert.deepEqual([...oemOneMedia.mediaSources], ['portalA']);
  assert.deepEqual([...oemOneMedia.dissentingMedia], ['portalB', 'portalC']);
  // detailReadings + evidenceVerdict no longer raise conflict when OEM + media agree.
  const detailResolved = core.detailReadings([
    {source: 'portalA', value: 'yes'},
    {source: 'portalB', value: 'yes'},
    {source: 'oem', value: 'yes', oem: true},
    {source: 'portalC', value: 'no'},
  ], opts);
  assert.equal(detailResolved.verdict, 'agreed');
  assert.equal(detailResolved.warning, '');
  assert.equal(detailResolved.resolution.status, 'oem_media');
  assert.deepEqual(Array.from(core.reviewIssues([{outcome: detailResolved.verdict}])), []);

  // 2. All media absent, OEM only -> use OEM value
  const oemOnly = core.resolveEvidence([{source: 'oem', value: false, oem: true}], opts);
  assert.equal(oemOnly.status, 'oem_only');
  assert.equal(oemOnly.resolved, true);
  assert.equal(oemOnly.key, false);
  assert.equal(core.evidenceVerdict([{source: 'oem', value: false, oem: true}], opts), 'oem');

  // 3. Exactly 1 media site conflicts with OEM -> use OEM value (even if that same site repeats)
  const oemOverride = core.resolveEvidence([
    {source: 'oem', value: 'AWD', oem: true},
    {source: 'portalA', value: 'FWD'},
    {source: 'portalA', value: 'FWD'},
  ], opts);
  assert.equal(oemOverride.status, 'oem_override');
  assert.equal(oemOverride.resolved, true);
  assert.equal(oemOverride.key, 'AWD');
  assert.deepEqual([...oemOverride.dissentingMedia], ['portalA']);
  assert.equal(oemOverride.rejected.length, 2);
  const detailOverride = core.detailReadings([
    {source: 'oem', value: 'AWD', oem: true},
    {source: 'portalA', value: 'FWD'},
  ], opts);
  assert.equal(detailOverride.verdict, 'oem');
  assert.equal(detailOverride.warning, '');

  // 4. No OEM, exactly 1 media site -> keep value + exact singleSource identifier
  const single = core.resolveEvidence([
    {source: 'portalA', value: '5.4'},
    {source: 'portalA', value: '5.4'},
  ], opts);
  assert.equal(single.status, 'single_media');
  assert.equal(single.resolved, true);
  assert.equal(single.key, '5.4');
  assert.equal(single.singleSource, 'portalA');
  assert.deepEqual([...single.mediaSources], ['portalA']);
  assert.equal(core.evidenceVerdict([{source: 'portalA', value: '5.4'}], opts), '');

  // 5. No OEM, >=2 media sites all agreeing -> multi_media
  const multi = core.resolveEvidence([
    {source: 'portalA', value: '5.4'},
    {source: 'portalB', value: '5.4'},
  ], opts);
  assert.equal(multi.status, 'multi_media');
  assert.equal(multi.resolved, true);
  assert.equal(multi.key, '5.4');
  assert.equal(multi.singleSource, null);
  assert.deepEqual([...multi.mediaSources], ['portalA', 'portalB']);
  assert.equal(core.evidenceVerdict([{source: 'portalA', value: '5.4'}, {source: 'portalB', value: '5.4'}], opts), 'agreed');

  // 6. No OEM, >=2 media sites disagreeing -> conflict
  const mediaConflict = core.resolveEvidence([
    {source: 'portalA', value: 'yes'},
    {source: 'portalB', value: 'no'},
  ], opts);
  assert.equal(mediaConflict.status, 'conflict');
  assert.equal(mediaConflict.resolved, false);
  assert.equal(mediaConflict.key, null);

  // 7. >=2 media sites all agree with each other, but conflict with OEM -> conflict
  const oemVsTwoAgreeing = core.resolveEvidence([
    {source: 'oem', value: 'yes', oem: true},
    {source: 'portalA', value: 'no'},
    {source: 'portalB', value: 'no'},
  ], opts);
  assert.equal(oemVsTwoAgreeing.status, 'conflict');
  assert.equal(oemVsTwoAgreeing.resolved, false);
  assert.deepEqual([...oemVsTwoAgreeing.dissentingMedia], ['portalA', 'portalB']);
  const detailConflict = core.detailReadings([
    {source: 'oem', value: 'yes', oem: true},
    {source: 'portalA', value: 'no'},
    {source: 'portalB', value: 'no'},
  ], opts);
  assert.equal(detailConflict.verdict, 'conflict');
  assert.equal(detailConflict.warning, 'conflict');

  // Edge cases: >=2 media split against OEM, OEM self-conflict, single media self-conflict,
  // unnamed media fail-closed, missing input, and multi-scope separation.
  assert.equal(core.resolveEvidence([
    {source: 'oem', value: 'A', oem: true},
    {source: 'portalA', value: 'B'},
    {source: 'portalB', value: 'C'},
  ], opts).status, 'conflict');
  assert.equal(core.resolveEvidence([
    {source: 'oem', value: 'A', oem: true},
    {source: 'oem', value: 'B', oem: true},
    {source: 'portalA', value: 'A'},
  ], opts).status, 'conflict');
  assert.equal(core.resolveEvidence([
    {source: 'portalA', value: 'A'},
    {source: 'portalA', value: 'B'},
  ], opts).status, 'conflict');
  // A self-contradicting media site cannot corroborate OEM.
  assert.equal(core.resolveEvidence([
    {source: 'oem', value: 'A', oem: true},
    {source: 'portalA', value: 'A'},
    {source: 'portalA', value: 'B'},
    {source: 'portalB', value: 'B'},
  ], opts).status, 'conflict');
  // Unnamed media disagreements fail closed instead of assuming a single portal.
  assert.equal(core.resolveEvidence([
    {source: 'oem', value: 'A', oem: true},
    {source: '', value: 'B'},
  ], opts).status, 'conflict');
  assert.equal(core.resolveEvidence([], opts).status, 'missing');
  const multiScope = core.resolveEvidence([
    {source: 'oem', value: 500, scope: 'CLTC', oem: true},
    {source: 'portalA', value: 450, scope: 'WLTC'},
  ], opts);
  assert.equal(multiScope.status, 'pending');
  assert.equal(multiScope.byScope.get('CLTC').status, 'oem_only');
  assert.equal(multiScope.byScope.get('WLTC').status, 'single_media');
});

test('series expansion preserves rows and source details show only unresolved differences', () => {
  const doc={createElement:control};
  let built=0, links=0, opened=false;
  const detail=core.variantDetails(doc,{
    summary:control('summary'),records:[{outcome:'matched'},{outcome:'conflict',value:'<raw>'}],
    describeCount:n=>String(n),
    renderIssue:r=>core.issueBlock(doc,'Review',[r.value]),
    sources:()=>{ links++; return [control('a')]; }
  });
  const card=core.seriesCard(doc,{
    key:'model',id:'series-0',expanded:false,title:control('h3'),count:control('small'),
    meta:control('div'),describe:v=>String(v),onChange:v=>{opened=v;},
    rows:()=>{ built++;return [core.variantRow(doc,control('h4'),[detail])]; }
  });
  const [btn,,list]=card.children;
  assert.equal(btn['aria-controls'],list.id);
  assert.equal(btn['aria-expanded'],'false');
  assert.equal(built,0);
  btn.fire('click');btn.fire('click');btn.fire('click');
  assert.equal(opened,true);
  assert.equal(btn['aria-expanded'],'true');
  assert.equal(list.hidden,false);
  assert.equal(built,1);
  assert.equal(list.children[0].children[1],detail);
  assert.equal(links,0);
  assert.equal(detail.children[0].children[0].textContent,'1');
  detail.open=true;detail.fire('toggle');detail.fire('toggle');
  assert.equal(links,1);
  assert.equal(detail.children.length,3);
  assert.equal(detail.children[1].className,'fact-evidence');
  assert.equal(detail.children[1].children[1].textContent,'<raw>');
  assert.equal(detail.children[2].className,'sku-source-links');
  const quiet=core.variantDetails(doc,{summary:control('summary'),records:[{outcome:'agreed'}],sources:()=>[]});
  quiet.open=true;quiet.fire('toggle');
  assert.equal(quiet.children.length,1);
  assert.equal(quiet.children[0].children.length,0);
});

test('number input steps use the finest representative precision of all observations', () => {
  const step = values => core.representativeStep(values, x => [x]);
  assert.equal(step([0,3,400]), '10');
  assert.equal(step([1.2, -2.3]), '1');
  assert.equal(step([5.5,5.45]), '0.1');
  assert.equal(step([.219,.28,.259]), '0.01');
  assert.equal(step([1e-7]), '0.000001');
  assert.equal(step([null,NaN,Infinity,'',undefined]), 'any');
  assert.equal(step([.2512,...Array(59).fill(.259)]), '0.01');
  assert.equal(step([.2512,...Array(49).fill(.259)]), '0.001');
});

test('range controls retain typed precision, enforce bounds on commit and cache by dataset',()=>{
  let rows = [{a:[1.23,1.456]}, {a:[]}], reads=0;
  const ranges=core.rangeControls({rows:()=>rows,read:(r,k)=>{reads++; return r[k];},
    messages:(key,side)=>({placeholder:side,label:key+side,invalid:'invalid',inverted:n=>'below '+n})});
  const input=()=>({dataset:{},setAttribute(k,v){this[k]=v;},setCustomValidity(t){this.error=t;}});
  const low=ranges.configure(input(),'a','min'), high=ranges.configure(input(),'a','max');
  assert.equal(low.step,'0.01');
  assert.equal(high.step,low.step);
  assert.equal(reads,2);
  assert.equal(low['aria-label'],'amin');
  low.value='0'; high.value='2.34567';
  ranges.apply(low,high,'','','max',10,true);
  assert.equal(low.max,'2.34567');
  assert.equal(high.min,'0');
  assert.equal(high.max,'10');
  high.value='12';ranges.apply(low,high,'','','max',10,true);
  assert.equal(high.value,'10');
  low.value='9'; high.value='1';
  assert.equal(ranges.apply(low,high,'','','max',10,false).inverted,true);
  assert.equal(high.error,'below 9');
  ranges.apply(low,high,'','','max',10,true);
  assert.equal(high.value,'9');
  assert.equal(high.error,'');
  low.value='15'; ranges.apply(low,high,'','','min',10,true);
  assert.equal(low.value,'9');
  rows=[{a:[80]}];
  assert.equal(ranges.step('a'),'10');
  rows[0].a=[8.1234]; ranges.clear();
  assert.equal(ranges.step('a'),'0.001');
  assert.equal(ranges.step('unknown'),'any');
  assert.equal(core.normalizeRangeBounds('invalid','3','min',null,true).min,'');
  assert.equal(core.normalizeRangeBounds('-1','','min',null,true,0).min,'0');
});

test('month boundaries, earliest supplied date, missing year and rectangle selection',()=>{
  const m=core.monthIndex(new Date('2026-12-31T16:00:00Z'),480);
  assert.equal(m,2027*12);
  const dates=core.listingMonths('2026-12 / 2024年1月 / 2026-13');
  assert.deepEqual(Array.from(dates),[m-1,m-36]);
  assert.equal(core.inListingWindow(m,dates,2026),false);
  assert.equal(core.inListingWindow(m,[],null,{allowMissingYear:true}),true);
  assert.equal(core.inListingWindow(m,[],2025),true);
  assert.equal(core.inListingWindow(m,[],2028),false);
  assert.equal(core.inListingWindow(m,[],2028,{modelYearLead:1}),true);
  for (const year of [Infinity,NaN,2029,2026.5,'99999','invalid']) {
    assert.equal(core.inListingWindow(m,[],year,{modelYearLead:1,allowMissingYear:true}),false);
  }
  assert.equal(core.inListingWindow(m,[m+1],2028,{modelYearLead:1}),false);
  assert.equal(core.inListingWindow(m,[m+1],2027),false);
  assert.deepEqual({...core.gridBounds({row:2,col:3},{row:1,col:4})},{top:1,bottom:2,left:3,right:4});
});

test('mobile tab navigation and badges work across the same rendered sections',()=>{
  const tabs=['a','b'].map(categoryId=>({dataset:{categoryId},setAttribute(k,v){this[k]=v;},closest(){return this;}}));
  const panels=tabs.map(({dataset})=>({dataset,focus(){this.focused=true;}}));
  const badge={keys:['a1','a2']},pane={scrollTop:45};
  const root={addEventListener(k,f){this[k]=f;},querySelectorAll(s){return ({
    '.major-category-button':tabs,'.mobile-category-panel':panels,'.major-category-badge':[badge],'.minor-content-pane':[pane]
  })[s];}};
  core.bindFilterTabs(root,(id,focus)=>core.activateFilterTab(root,id,focus));
  root.keydown({target:tabs[0],key:'ArrowDown',preventDefault(){}});
  assert.equal(tabs[1]['aria-selected'],'true');
  assert.equal(panels[0].hidden,true);
  root.keydown({target:tabs[1],key:'Enter',preventDefault(){}});
  assert.equal(panels[1].focused,true);
  assert.equal(pane.scrollTop,0);
  core.updateFilterBadges(root,id=>id==='a1');
  assert.equal(badge.textContent,'1');
  core.updateFilterBadges(root,()=>false);
  assert.equal(badge.hidden,true);
});

test('layout keeps disabled core settings disabled and removes empty and duplicate sections', () => {
  const layout=core.filterLayout('brand',id=>id==='bluetooth_key'?'phone':id);
  assert.equal(layout.order.length,8);
  assert.deepEqual(Array.from(layout.order).slice(0,3),['remote_start','brand','phone']);
  assert.equal(layout.order.at(-1),'exclude_non_plug');
  assert.equal(layout.isCore('exclude_non_plug'),true);
  const filters=layout.resetCommon({phone:1,brand:['A'],old:7},{remote_start:true,phone:0,price:50,exclude_non_plug:true});
  assert.deepEqual({...filters},{phone:1,brand:['A'],price:50});
  assert.equal(layout.isCore('rear'),false);
  assert.deepEqual({...layout.resetCommon({phone:{core:false}},{},v=>v.core)},{});
  const cats=[{id:'a',sections:[{id:'b',conditionIds:['phone','exclude_non_plug','price','rear','rear']}]},
    {id:'z',sections:[{id:'e',conditionIds:['unknown','price']}]}];
  const groups=layout.commonGroups(cats,['phone','exclude_non_plug','price','rear']);
  assert.equal(groups.length,1);
  assert.deepEqual(Array.from(groups[0].sections[0].conditionIds),['price','rear']);
  assert.equal(cats[0].sections[0].conditionIds.length,5);
  assert.throws(()=>core.filterLayout('remote_start'),/duplicate/);
});

test('local pins participate in ordering, group removal and resets after field mapping', () => {
  const pins = ['limit', 'switch'];
  const layout = core.filterLayout('brand', id => 'field_' + id, {extraPinned: pins});
  pins.pop();
  assert.ok(Object.isFrozen(layout.order));
  assert.deepEqual(Array.from(layout.order.slice(-3)), ['field_exclude_non_plug', 'limit', 'switch']);
  assert.equal(layout.isCore('switch'), true);
  assert.equal(core.filterLayout('brand').isCore('switch'), false);
  // Legacy CN caller repeating exclude_non_plug in extraPinned remains compatible without duplication.
  const cnCompat = core.filterLayout('exclude_hima', undefined, {extraPinned: ['exclude_non_plug']});
  assert.equal(cnCompat.order.length, 8);
  assert.equal(cnCompat.order.at(-1), 'exclude_non_plug');
  // Legacy AU caller whose localKey omits exclude_non_plug stays compatible until upgraded.
  const auLegacy = core.filterLayout('exclude_make', id => id === 'exclude_non_plug' ? undefined : id);
  assert.equal(auLegacy.order.length, 7);
  assert.equal(auLegacy.isCore('exclude_non_plug'), false);
  const ids = ['limit', 'field_brand', 'field_exclude_non_plug', 'choice', 'switch'];
  const groups = layout.commonGroups([{sections: [{conditionIds: ids}]}], ids);
  assert.deepEqual(Array.from(groups[0].sections[0].conditionIds), ['choice']);
  const defaults = {limit: true, switch: true, choice: ['b']};
  const current = {limit: {core: true}, choice: ['a']};
  assert.deepEqual({...layout.resetCommon(current, defaults)}, {limit: current.limit, choice: ['b']});
  assert.deepEqual({...layout.resetCommon(current, defaults, () => false)}, {choice: ['b']});
  for (const extraPinned of [['field_brand'], ['field_exclude_non_plug', 'field_exclude_non_plug'], ['a', 'a'], [''], [' '], Array(1), 'a']) {
    assert.throws(() => core.filterLayout('brand', id => 'field_' + id, {extraPinned}), /filter/);
  }
});

test('restricted choices survive redraws and ignore disabled or unknown events', () => {
  const controls = core.choiceControls(['a', 'b', 'c'], {
    allowed: value => value !== 'b',
    title: (value, disabled) => disabled ? 'blocked ' + value : '',
  });
  const original = Object.freeze(['b', 'a', 'b', 'stale']);
  assert.deepEqual([...controls.reset(original)], ['b', 'a']);
  assert.deepEqual([...controls.restrict(true)], ['a']);
  assert.deepEqual([...controls.restrict(true)], ['a']);
  const permitted = ['a', 'b', 'c'].filter(controls.enabled);
  assert.equal(core.matchesAllChoices(permitted, ['c', 'a']), true);
  assert.equal(core.matchesAllChoices(permitted, ['a', 'b']), false);
  assert.equal(core.matchesAllChoices(permitted, []), false);
  const input = {checked: true}, label = {};
  controls.sync(input, label, 'b');
  assert.deepEqual(input, {type: 'checkbox', checked: false, disabled: true});
  assert.equal(label.title, 'blocked b');
  controls.sync(input, null, 'b');
  assert.deepEqual([...controls.change('b', false)], ['a']);
  assert.deepEqual([...controls.change('stale', true)], ['a']);
  assert.deepEqual([...controls.restrict(false)], ['b', 'a']);
  controls.sync(input, label, 'b');
  assert.equal(input.checked, true);
  assert.equal(input.disabled, false);
  assert.equal(label.title, '');
  assert.equal(controls.enabled('stale'), false);
});

test('edits, resets and saved selections cannot revive stale choices', () => {
  const controls = core.choiceControls([0, 1, 2], {allowed: n => n !== 1});
  controls.reset([1]);
  assert.deepEqual([...controls.restrict(true)], []);
  assert.deepEqual([...controls.change(1, true)], []);
  controls.change(0, true);
  assert.deepEqual([...controls.restrict(false)], [0]);
  controls.reset([0, 1, 2]);
  controls.restrict(true);
  controls.change(2, false);
  assert.deepEqual([...controls.restrict(false)], [0]);
  controls.reset([1]);
  controls.restrict(true);
  controls.reset(['old', 1, 2], true, v => v === 'old' ? 0 : v);
  assert.deepEqual([...controls.restrict(false)], [0, 2]);
  controls.reset([1]);
  controls.restrict(true);
  controls.reset();
  assert.deepEqual([...controls.restrict(false)], []);
  const independent = core.choiceControls([0, 1]);
  const rule = {values: independent.reset(['0', '1'], false, parseInt)};
  assert.deepEqual([...rule.values], [0, 1]);
  rule.values = independent.change(0, false);
  rule.values.push(0);
  assert.deepEqual([...independent.selected()], [1]);
  const label = {title: 'existing'};
  independent.sync({}, label, 1);
  assert.equal(label.title, 'existing');
  assert.equal(core.matchesAllChoices(independent.selected(), []), false);
  assert.equal(core.matchesAllChoices(independent.selected(), [1, 0]), false);
});

test('energyControls folds mild hybrids into hybrid, omits catch-all other, and links exclude_non_plug across markets', () => {
  // Market A (CN-style lowercase codes with legacy "other" saved migration)
  const cn = core.energyControls({
    aliases: {mhev: 'hev', '48v': 'hev'},
    legacy: {other: 'hev'},
    title: (_, disabled) => disabled ? 'uncheck exclude_non_plug first' : '',
  });
  assert.deepEqual([...cn.values], ['bev', 'erev', 'phev', 'hev', 'ice']);
  assert.deepEqual([...cn.plugIn], ['bev', 'erev', 'phev']);
  assert.equal(cn.values.includes('other'), false);
  assert.equal(cn.fold('48v'), 'hev');
  assert.equal(cn.fold('mhev'), 'hev');
  assert.equal(cn.fold('other'), 'other');
  assert.equal(cn.isPlugIn('bev'), true);
  assert.equal(cn.isPlugIn('48v'), false);
  assert.equal(cn.isPlugIn('ice'), false);
  assert.equal(cn.isPlugIn('other'), false);
  assert.equal(cn.matchesPlugIn(['bev', 'phev']), true);
  assert.equal(cn.matchesPlugIn(['phev', '48v']), false);
  assert.equal(cn.matchesPlugIn(['ice']), false);
  assert.equal(cn.matchesPlugIn(['other']), false);
  assert.equal(cn.matchesPlugIn([]), false);
  // 48V / MHEV observations match HEV without letting unknown "other" observations match HEV.
  assert.equal(cn.matchesChoices(['hev'], ['48v']), true);
  assert.equal(cn.matchesChoices(['hev'], ['hev', 'mhev']), true);
  assert.equal(cn.matchesChoices(['ice'], ['48v']), false);
  assert.equal(cn.matchesChoices(['hev'], ['other']), false);
  // Saved legacy "other" migrates to "hev" when unrestricted and drops when exclude_non_plug is active.
  assert.deepEqual([...cn.reset(['bev', 'other'], false)], ['bev', 'hev']);
  assert.equal(cn.restricted(), false);
  assert.deepEqual([...cn.restrict(true)], ['bev']);
  assert.equal(cn.restricted(), true);
  assert.equal(cn.enabled('hev'), false);
  assert.equal(cn.enabled('ice'), false);
  assert.equal(cn.enabled('phev'), true);
  const rows = cn.values.map(v => [{}, {}, v]);
  cn.syncAll(rows);
  assert.equal(rows[0][0].checked, true);
  assert.equal(rows[0][0].disabled, false);
  assert.equal(rows[3][0].checked, false);
  assert.equal(rows[3][0].disabled, true);
  assert.equal(rows[3][1].title, 'uncheck exclude_non_plug first');
  // Unchecking exclude_non_plug before editing energy choices restores hidden non-plug picks.
  assert.deepEqual([...cn.restrict(false)], ['bev', 'hev']);
  cn.syncAll(rows);
  assert.equal(rows[3][0].checked, true);
  assert.equal(rows[3][0].disabled, false);
  assert.equal(rows[3][1].title, '');
  // Checking exclude_non_plug when only non-plug was selected clears active choices instead of yielding empty mismatch.
  assert.deepEqual([...cn.reset(['hev'], false)], ['hev']);
  assert.deepEqual([...cn.restrict(true)], []);
  // Editing while restricted discards hidden non-plug picks permanently.
  assert.deepEqual([...cn.change('erev', true)], ['erev']);
  assert.deepEqual([...cn.restrict(false)], ['erev']);
  // Snapshot saved with exclude_non_plug=true discards legacy non-plug values immediately.
  assert.deepEqual([...cn.reset(['phev', 'other', 'ice'], true)], ['phev']);
  assert.deepEqual([...cn.restrict(false)], ['phev']);

  // Market B (AU-style uppercase codes with separate Petrol/Diesel and MHEV -> HEV folding)
  const au = core.energyControls({
    values: ['BEV', 'EREV', 'PHEV', 'HEV', 'Petrol', 'Diesel'],
    plugIn: ['BEV', 'EREV', 'PHEV'],
    aliases: {MHEV: 'HEV'},
    legacy: {Other: 'HEV'},
  });
  assert.equal(au.values.includes('MHEV'), false);
  assert.equal(au.values.includes('Other'), false);
  assert.equal(au.matchesPlugIn(['MHEV']), false);
  assert.equal(au.matchesPlugIn(['Petrol']), false);
  assert.equal(au.matchesPlugIn(['Diesel']), false);
  assert.equal(au.matchesPlugIn(['EREV']), true);
  assert.equal(au.matchesChoices(['HEV'], ['MHEV']), true);
  assert.equal(au.matchesChoices(['HEV'], ['Other']), false);
  assert.deepEqual([...au.reset(['MHEV', 'BEV'], false)], ['HEV', 'BEV']);
  assert.deepEqual([...au.restrict(true)], ['BEV']);
  assert.equal(au.enabled('MHEV'), false);
  assert.equal(au.enabled('Petrol'), false);
  assert.equal(au.enabled('Diesel'), false);
  assert.deepEqual([...au.restrict(false)], ['HEV', 'BEV']);

  for (const bad of [
    {values: []},
    {values: ['bev', 'bev']},
    {values: ['bev', ' ']},
    {values: ['bev', 'hev'], plugIn: []},
    {values: ['bev', 'hev'], plugIn: ['phev']},
    {aliases: {mhev: 'unknown'}},
    {legacy: {other: 'unknown'}},
    {aliases: []},
    {fold: 'not-a-fn'},
  ]) {
    assert.throws(() => core.energyControls(bad), {name: 'TypeError'});
  }
});

test('desktop and mobile use the same fields, active tab, translated titles and one visual layer', () => {
  function element(tag) {
    return {tag,dataset:{},attrs:{},children:[],appendChild(node){this.children.push(node);},
      setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,f){this[k]=f;}};
  }
  const shell=element('div'),doc={head:element('head'),querySelector:()=>shell,createElement:element};
  core.mountCatalogue(doc);core.mountCatalogue(doc);
  assert.equal(doc.head.children.length,1);
  assert.match(doc.head.children[0].textContent, /\.workspace > \.scope-note:not\(\[hidden\]\).*grid-column:1\/-1/);
  assert.match(doc.head.children[0].textContent, /\.center-choice-options label:has\(input:disabled\)/);
  assert.match(doc.head.children[0].textContent, /#centerConditionList \{ display:block; column-width:290px;/);
  assert.match(doc.head.children[0].textContent, /#centerConditionList \.condition-minor-group \{[^}]*display:inline-flex/);
  assert.match(doc.head.children[0].textContent, /#centerConditionList \.center-choice-options \{ display:contents; \}/);
  assert.equal(shell.dataset.catalogueLayout,'shared');
  const groups=['a','b'].map(id=>({id,label:id,sections:[{id:'item',conditionIds:[id]}]}));
  let selected='';
  for (const mobile of [true,false]) {
    const seen=[],root=element('div');
    const active=core.renderFilterGroups(doc,root,groups,{mobile,active:'b',
      makeItem(id){seen.push(id);return element('input');},
      caption(node,group){node.textContent='text '+group.id;},
      count:group=>group.id==='b'?1:0,onTab:id=>{selected=id;}});
    assert.deepEqual(seen,['a','b']);
    assert.equal(active,'b');
    if (mobile) {
      const [rail,pane]=root.children[0].children;
      assert.equal(rail.children[0].attrs['aria-controls'],pane.children[0].id);
      assert.ok(pane.children[0].hidden);
      assert.equal(rail.children[1].children[0].textContent,'text b');
      assert.equal(rail.children[1].children[1].textContent,'1');
      rail.children[0].click();
      assert.equal(selected,'a');
    } else {
      assert.equal(root.children[0].className,'condition-major-group');
      assert.equal(root.children.length,2);
    }
  }
});

test('price ranges include every comparable observation and preserve zero', () => {
  assert.equal(core.withinBounds([0, 3], 0, 3), true);
  assert.equal(core.withinBounds([10, 20], '', 15), false);
  assert.equal(core.withinBounds([], 0, 10), false);
});

test('condition choices require evidence and reject conflicting reports in either order', () => {
  const selected = Object.freeze(['a', 'b']);
  assert.equal(core.matchesAllChoices(selected, []), false);
  assert.equal(core.matchesAllChoices(selected, ['b', 'a', 'b']), true);
  for (const reports of [['a', 'c'], ['c', 'a']]) {
    assert.equal(core.matchesEnum(selected, reports), true);
    assert.equal(core.matchesAllChoices(selected, reports), false);
  }
});

test('assessment records applicable gaps in order and keeps ordinary filters strict', () => {
  const rules = new Map([
    ['z', ['a']], ['skip', ['b']], ['x', ['a', 'b']], ['y', ['c']], ['tag', ['a']],
  ]);
  const assess = fields => core.assessConditions({fields}, rules, {
    isCondition: (_, key) => key !== 'tag',
    applicable: (_, key) => key !== 'skip',
    valuesOf: (row, key) => {
      assert.ok(key !== 'tag' && key !== 'skip');
      return row.fields[key];
    },
    matches: (row, key, choices, values) => key === 'tag'
      ? core.matchesEnum(choices, row.fields[key])
      : core.matchesAllChoices(choices, values),
  });
  const fields = Object.freeze({z: [], x: ['b', 'a'], tag: ['c', 'a']});
  const result = assess(fields);
  assert.deepEqual(Array.from(result.pending), ['z', 'y']);
  assert.equal(result.checked, 1);
  const unknown = assess({tag: ['a']});
  assert.deepEqual(Array.from(unknown.pending), ['z', 'x', 'y']);
  assert.equal(unknown.checked, 0);
  assert.equal(assess({...fields, x: ['a', 'c']}), null);
  assert.equal(assess({...fields, tag: []}), null);
});

test('flat rows can require evidence per rule and check all numeric reports including zero', () => {
  const rules = Object.entries({x: {max: 2}, y: {max: 1, optional: true}});
  const assess = row => core.assessConditions(row, rules, {
    valuesOf: (row, key) => row[key] == null ? [] : [row[key]].flat(),
    allowMissing: (row, key, rule) => rule.optional && !row.required,
    matches: (_, key, rule, values) => core.withinBounds(values, 0, rule.max),
  });
  const exact = assess({x: [0, 2], y: 0});
  assert.deepEqual(Array.from(exact.pending), []);
  assert.equal(exact.checked, 2);
  assert.deepEqual(Array.from(assess({x: 0}).pending), ['y']);
  assert.equal(assess({x: 0, required: true}), null);
  assert.equal(assess({y: 1}), null);
  assert.equal(assess({x: [1, 3]}), null);
});

test('only a single gap with confirmed evidence qualifies for review', () => {
  const rules = [['z', [0]], ['x', [1]], ['y', [2]], ['tag', ['a']]];
  const assess = row => core.assessConditions(row, rules, {
    isCondition: (_, key) => key !== 'tag',
    applicable: (row, key) => Object.hasOwn(row.fields, key),
    valuesOf: (row, key) => row.fields[key],
    matches: (row, key, choices, values) => key === 'tag'
      ? choices.includes(row.tag) : core.matchesAllChoices(choices, values),
  });
  const item = (fields, tag = 'a') => Object.freeze({fields, tag});
  const rows = Object.freeze([
    item({z: [0], x: []}), item({y: [2]}), item({x: []}),
    item({z: [], x: [1], y: []}), item({z: [], x: [1, 2]}),
    item({z: [], y: [2]}), item({x: []}, 'b'), item({}),
  ]);
  const {exact, review, gaps} = core.partitionMatches(rows, assess);
  assert.deepEqual(Array.from(exact, row => row.fields), [rows[1].fields, rows[7].fields]);
  assert.ok(exact.every(row => row.pending.length === 0));
  assert.deepEqual(Array.from(review, row => row.fields), [rows[0].fields, rows[5].fields]);
  assert.deepEqual(Array.from(review, row => [...row.pending]), [['x'], ['z']]);
  assert.deepEqual(Array.from(gaps, keys => [...keys]), [['x'], ['z', 'y']]);
});

test('flat row adapters control review eligibility and can retain original row identities', () => {
  const rows = [{x: 0}, {x: 1}, {y: 0}, {x: 1, y: 0}];
  const rules = [['x', 1], ['y', 1]];
  const assess = row => core.assessConditions(row, rules, {
    valuesOf: (row, key) => row[key] == null ? [] : [row[key]],
    allowMissing: (_, key) => key === 'y',
    matches: (_, key, max, values) => core.withinBounds(values, 0, max),
  });
  const {exact, review, gaps} = core.partitionMatches(rows.values(), assess, {
    isReview: (row, result) => row.x === 0 && result.checked === 1,
    project: row => row,
  });
  assert.deepEqual([exact.length, review.length, gaps.length], [1, 1, 1]);
  assert.equal(exact[0], rows[3]);
  assert.equal(review[0], rows[0]);
  assert.deepEqual([...gaps[0]], ['y']);
});

test('count filters intersect at individual cells before summing members', () => {
  const parts = Object.freeze({
    p: Object.freeze({x: 5}), q: Object.freeze({y: 4, x: 1}), r: Object.freeze({y: 7}),
  });
  const select = (keys, members) => core.subsetCounts(parts, {
    acceptPartition: key => keys.includes(key),
    acceptMember: member => core.matchesEnum(members, [member]),
  });
  assert.equal(select(['p'], ['y']), null);
  const result = select(['p', 'q', 'r'], ['x']);
  assert.deepEqual(Array.from(result.partitions), ['p', 'q']);
  assert.deepEqual({...result.counts}, {x: 6});
  assert.equal(result.total, 6);
  const limited = select(['q', 'r'], ['x', 'y']);
  assert.deepEqual(Array.from(limited.partitions), ['q', 'r']);
  assert.deepEqual({...limited.counts}, {y: 11, x: 1});
  assert.equal(limited.total, 12);
  assert.equal(core.subsetCounts(parts).total, 17);
});

test('adapters can wrap a flat count map and filter either dimension alone', () => {
  const counts = {['__proto__']: 2, constructor: 3, x: 1};
  const parts = {'': counts, empty: {}};
  const result = core.subsetCounts(parts, {acceptMember: member => member !== 'x'});
  assert.deepEqual(Array.from(result.partitions), ['']);
  assert.deepEqual({...result.counts}, {['__proto__']: 2, constructor: 3});
  assert.equal(result.total, 5);
  assert.equal(core.subsetCounts(parts, {acceptPartition: key => key === 'empty'}), null);
});

test('a count subset cannot silently coerce counts or lose integer precision', () => {
  for (const count of [true, '2', 1.5, 0, -1, NaN]) {
    assert.throws(() => core.subsetCounts({p: {x: count}}), /count/);
  }
  assert.throws(() => core.subsetCounts({p: {x: Number.MAX_SAFE_INTEGER, y: 1}}), /count/);
});

test('field visibility follows the adapter across all reports without changing selection', () => {
  const fields = Object.freeze([['flag', 'Flag'], ['blank', 'Blank'], ['size', 'Size']]);
  const rows = [{reports: [{size: 0}]}, {reports: [{}, {flag: false}]}];
  const present = (row, [key]) => row.reports.some(report => report[key] !== undefined);
  assert.deepEqual(core.populatedFields(fields, rows, present), [fields[0], fields[2]]);
  assert.deepEqual(core.populatedFields(fields, [], present), []);

  const keys = Object.freeze(['b', 'a']);
  const visible = matches => core.populatedFields(keys, matches,
    (row, key) => row[key] != null && row[key] !== '', {keepWhenEmpty: true});
  assert.deepEqual(visible([{a: '', b: 0}]), ['b']);
  assert.deepEqual(visible([{}]), []);
  assert.deepEqual(visible([]), ['b', 'a']);
});

test('field counts include each populated key once across sparse reports', () => {
  const reports = [
    {data: {x: null, y: 0, z: '', missing: undefined}},
    {},
    {data: {x: false, z: 'one', missing: null}},
    {data: {z: 'two', missing: ''}},
  ];
  const options = {fieldsOf: report => report.data};
  assert.equal(core.countReportedFields([], options), 0);
  assert.equal(core.countReportedFields([{a: 0, b: false, c: ''}]), 2);
  assert.equal(core.countReportedFields(reports.values(), options), 3);
  assert.equal(core.countReportedFields(reports.slice().reverse(), options), 3);
});

test('field counts apply local presence and alias rules before deduplication', () => {
  const reports = [
    {prefix: 'left', data: {left_x: '-', left_y: 1, left_unused: '-'}},
    {prefix: 'right', data: {right_x: 0, right_y: 2, right_Y: false}},
  ];
  assert.equal(core.countReportedFields(reports, {
    fieldsOf: report => report.data,
    isPresent: value => value !== '-',
    keyOf: (key, report) => key.slice(report.prefix.length + 1),
  }), 3);
});

test('flat reports use only own fields and can exclude inapplicable values per row', () => {
  const row = Object.setPrototypeOf({enabled: false, x: 1, ['__proto__']: 0}, {inherited: 1});
  const reports = [Object.freeze(row), Object.freeze({enabled: true, y: 0, constructor: false})];
  assert.equal(core.countReportedFields(reports, {
    isPresent: (value, key, report) => key !== 'enabled' && (key !== 'x' || report.enabled),
  }), 3);
});

test('coverage separates missing cells, explicit negatives and per-row evidence flags', () => {
  const rows = [{x: 0, y: false}, {x: 1}, {}];
  const [x, y, z] = core.fieldCoverage(rows, ['x', 'y', 'z'], {
    classify(row, field) {
      if (!Object.hasOwn(row, field)) return null;
      return {observed: true, flags: row[field] === 1 ? ['flag', 'flag', 'conflict'] : []};
    },
  });
  assert.deepEqual([x.total, x.observed, x.missing, x.missingRate], [3, 2, 1, 1 / 3]);
  assert.deepEqual({...x.counts}, {flag: 1, conflict: 1});
  assert.deepEqual([y.observed, y.missing], [1, 2]);
  assert.deepEqual([z.observed, z.missingRate], [0, 1]);
});

test('coverage can exclude inapplicable rows and count references without filling gaps', () => {
  const fields = [{key: 'x'}, {key: 'unused'}];
  const rows = [{values: [0]}, {values: [], reference: true}, {skip: true}];
  const [x, empty] = core.fieldCoverage(rows.values(), fields, {
    applicable: (row, field) => !row.skip && field.key === 'x',
    classify: row => ({observed: row.values.length > 0, flags: row.reference ? ['reference'] : []}),
  });
  assert.equal(x.field, fields[0]);
  assert.deepEqual([x.observed, x.total, x.missingRate, x.counts.reference], [1, 2, 0.5, 1]);
  assert.deepEqual([empty.total, empty.missing, empty.missingRate], [0, 0, null]);
});

test('bounded ranked windows keep the head and cover a nondivisible tail without repeats', () => {
  const ranked = Object.freeze(['a', 'b', 'c', 'd', 'e', 'f']);
  const take = cycle => core.rankedWindow(ranked, {limit: 3, fixed: 1, cycle});
  assert.deepEqual(take(0), ['a', 'b', 'c']);
  assert.deepEqual(take(1), ['a', 'd', 'e']);
  assert.deepEqual(take(2), ['a', 'f', 'b']);
  assert.deepEqual(take(5), take(0));
  assert.deepEqual(take(Number.MAX_SAFE_INTEGER), take(Number.MAX_SAFE_INTEGER % 5));
  assert.deepEqual(core.rankedWindow(ranked, {limit: 0}), []);
  assert.deepEqual(core.rankedWindow(ranked, {limit: 2, fixed: 2}), ['a', 'b']);
  assert.deepEqual(core.rankedWindow(ranked, {limit: 8, cycle: 3}), ranked);
  for (const args of [{fixed: 4}, {limit: -1}, {cycle: 0.5}, {cycle: -1}]) {
    assert.throws(() => core.rankedWindow(ranked, {limit: 3, ...args}), /window/);
  }
});

test('missing values follow zero in either direction and tie for the next level', () => {
  const rows = Object.freeze([{rank: 2}, {rank: 1, size: null}, {size: 0}, {size: 3}]);
  const compare = core.compareByValue((row, level) => row[level.field],
    (a, b, level) => level.dir === 'desc' ? b - a : a - b);
  const sort = dir => core.sortRows(rows, [{field: 'size', dir}, {field: 'rank', dir: 'asc'}],
    () => assert.fail('unused count'), compare, 'count');
  assert.deepEqual(sort('asc'), [rows[2], rows[3], rows[1], rows[0]]);
  assert.deepEqual(sort('desc'), [rows[3], rows[2], rows[1], rows[0]]);
});

test('adapters select comparable reports and define field-specific gaps within source ties', () => {
  const rows = [
    {reports: [{value: 8}, {eligible: true, value: 1}]},
    {reports: [{eligible: true, value: ''}, {}]},
    {reports: [{eligible: true, value: 9}]},
    {reports: [{eligible: true, value: 2}, {}]},
  ];
  const compare = core.compareByValue(
    (row, level) => row.reports.find(report => report.eligible)?.[level.field],
    (a, b) => b - a,
    (value, level) => level.field === 'value' && Number.isFinite(value));
  const sorted = core.sortRows(rows, [{field: 'value'}, {field: 'count', dir: 'desc'}],
    row => row.reports.length, compare, 'count');
  assert.deepEqual(sorted, [rows[3], rows[0], rows[1], rows[2]]);
});

test('grouping follows first appearance and keeps distinct keys with the same label', () => {
  const rows = Object.freeze([
    {scope: 'b', label: 'X'}, {scope: 'a', label: 'X'}, {scope: 'b', label: 'x'},
  ]);
  const identity = row => ({key: JSON.stringify([row.scope, row.label.toLowerCase()]), name: row.label});
  const groups = core.groupRows(rows, identity);
  assert.deepEqual(Array.from(groups, g => [g.name, g.order, g.representative, g.rank]),
    [['X', 0, rows[0], null], ['X', 1, rows[1], null]]);
  assert.deepEqual(Array.from(groups[0].rows), [rows[0], rows[2]]);
  assert.equal(groups[1].rows[0], rows[1]);
  assert.equal(core.groupRows([], identity).length, 0);
});

test('an adapter can order groups by display name alone while equal names stay in input order', () => {
  const rows = [{key: 1, name: 'B'}, {key: 2, name: 'A'}, {key: 3, name: 'A'}];
  const groups = core.groupRows(rows, row => row, {
    breakTies: (a, b) => a.name.localeCompare(b.name),
  });
  assert.deepEqual(Array.from(groups, g => g.key), [2, 3, 1]);
});

test('group ranks consider every report, retain zero and place missing groups last in either direction', () => {
  const rows = Object.freeze([
    {key: 'a', values: {size: [4, 8]}}, {key: 'b', values: {}},
    {key: 'c', values: {size: [2, 9]}}, {key: 'a', values: {size: [3, 0]}},
    {key: 'b', values: {size: [null, '', NaN, Infinity]}}, {key: 'd', values: {size: []}},
  ]);
  const ranked = compare => core.groupRows(rows, row => ({key: row.key}), {
    valuesOf: row => row.values.size, compare,
  });
  const asc = ranked();
  const desc = ranked((a, b) => b - a);
  const ranks = groups => Array.from(groups, g => [g.key, g.rank]);
  assert.deepEqual(ranks(asc), [['a', 0], ['c', 2], ['b', null], ['d', null]]);
  assert.deepEqual(ranks(desc), [['c', 9], ['a', 8], ['b', null], ['d', null]]);
  assert.equal(asc[0].representative, rows[3]);
  assert.equal(desc[1].representative, rows[0]);
  assert.equal(asc[2].representative, rows[1]);
  assert.deepEqual(Array.from(asc[0].rows), [rows[0], rows[3]]);
});

test('flat rows can supply local presence rules and break group ties using the first best row', () => {
  const rows = [
    {key: 'a', size: -1, priority: 0}, {key: 'b', size: 2, priority: 1},
    {key: 'a', size: 2, priority: 3}, {key: 'a', size: 2, priority: 0},
  ];
  const options = {valuesOf: row => [row.size], isPresent: value => value >= 0};
  const groups = core.groupRows(rows, row => row, options);
  assert.equal(groups[0].representative, rows[2]);
  const sorted = core.groupRows(rows, row => row, {
    ...options, breakTies: (a, b) => a.representative.priority - b.representative.priority,
  });
  assert.deepEqual(Array.from(sorted, g => [g.key, g.order]), [['b', 1], ['a', 0]]);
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

test('agreed readings retain original reports and require every existing reading to agree', () => {
  const facts = [{source: 'a', value: '0.0'}, {source: 'b', value: '0'}];
  const read = fact => Number(fact.value);
  const agreed = core.agreedReading(facts.values(), read, [0, 0]);
  assert.equal(agreed.value, 0);
  assert.equal(agreed.facts[0], facts[0]);
  assert.equal(agreed.facts[1], facts[1]);
  assert.equal(facts[0].value, '0.0');
  for (const held of [null, [], [1], [0, 1], ['0']]) {
    assert.equal(core.agreedReading(facts, read, held), null);
  }
  assert.equal(core.agreedReading([], read), null);
  assert.equal(core.agreedReading([...facts, {value: '1'}], read), null);
  for (const invalid of [null, '', ' ', NaN, Infinity]) {
    assert.equal(core.agreedReading([invalid], x => x), null);
  }
  const nested = [{spec: {mode: 'X'}}, {spec: {mode: 'x'}}];
  assert.equal(core.agreedReading(nested, f => f.spec.mode.toLowerCase()).value, 'x');
});

test('availability requires evidence for the requested member', () => {
  const classify = fact => fact.skip ? null : [fact.key?.toLowerCase() ?? null, fact.state];
  const facts = [
    {state: 'standard'}, {key: 'B', state: 'absent'},
    {key: 'A', state: 'unknown'}, {key: 'A', state: 'absent', skip: true},
  ];
  const resolve = key => core.resolveAvailability(facts, key, classify);
  assert.equal(resolve('a'), null);
  facts.push({key: 'A', state: 'optional'});
  assert.equal(resolve('a'), 'optional');
  assert.equal(resolve('b'), 'absent');
  assert.equal(resolve('c'), null);
  facts.push({state: 'absent'});
  assert.equal(resolve('a'), 'absent');
});

test('optional evidence stays distinct from standard and a denial wins in either order', () => {
  const resolve = states => core.resolveAvailability(states, 0, state => [0, state]);
  assert.equal(resolve([]), null);
  assert.equal(resolve(['unknown', 'standard']), 'standard');
  for (const states of [['standard', 'optional'], ['optional', 'standard']]) {
    assert.equal(resolve(states), 'optional');
    assert.equal(resolve([...states, 'absent']), 'absent');
    assert.equal(resolve(['absent', ...states]), 'absent');
  }
});

test('matching keeps source context and rejects even a third hit on the same key', () => {
  const hits = [
    {source: 'a', id: 1, row: 0}, {source: 'b', id: 1, row: 1},
    {source: 'a', id: 1, row: 2}, {source: 'a', id: 1, row: 3},
  ];
  const key = hit => JSON.stringify([hit.source, hit.id]);
  const index = core.uniqueIndex(hits, key);
  assert.equal(index.get(key(hits[0])), null);
  assert.equal(index.get(key(hits[1])), hits[1]);
  assert.equal(index.get(key({source: 'c', id: 1})), undefined);
});

test('adapter keys can disambiguate a shared label without matching missing labels', () => {
  const rows = [{label: 'A', id: 0}, {label: 'A', id: 1}, {label: ''}, {}, {label: null}];
  const labels = core.uniqueIndex(rows, row => row.label);
  assert.equal(labels.size, 1);
  assert.equal(labels.get('A'), null);
  const ids = core.uniqueIndex(rows, row => row.id);
  assert.equal(ids.get(0), rows[0]);
  assert.equal(ids.get(1), rows[1]);
});

test('graded lists keep opposing grades and first spelling without attributing ungraded facts', () => {
  const reports = [
    {items: ['Beta', 'Alpha', 'Extra']},
    {items: ['alpha', 'alpha', 'Gamma'], grade: 'optional'},
    {items: ['ALPHA', 'beta'], grade: 'standard'},
  ];
  const result = core.gradedMembers(reports, {
    split: r => r.items,
    classify: (name, r) => ({key: name.toLowerCase(), name, grade: r.grade}),
  });
  assert.equal(result.conflict, true);
  assert.deepEqual(Array.from(result.members, m => [m.name, m.grade, m.disputed]), [
    ['Beta', 'standard', false], ['Alpha', 'standard', true], ['Alpha', 'optional', true],
    ['Gamma', 'optional', false], ['Extra', null, false],
  ]);
  const evidence = result.members[1].evidence;
  assert.deepEqual([...evidence.get('optional')], [reports[1]]);
  assert.deepEqual([...evidence.get('standard')], [reports[2]]);
  assert.deepEqual([...evidence.get(null)], [reports[0]]);
});

test('graded lists honor adapter ordering and veto unsafe projections', () => {
  const project = reports => core.gradedMembers(reports, {
    split: text => core.splitEnumList(text),
    classify: part => part === '?' ? null : {name: part, grade: part === '!' ? 'absent' : null},
    compare: (a, b) => a.name.localeCompare(b.name),
  });
  const result = project(['B, A(x,y), ?', 'B']);
  assert.equal(result.conflict, false);
  assert.deepEqual(Array.from(result.members, m => m.name), ['A(x,y)', 'B']);
  assert.equal(project(['?']), null);
  assert.equal(project(['A', '!']), null);
  assert.equal(project(['!', 'A']), null);
  assert.equal(core.gradedMembers(['A'], {classify: name => ({name, key: ' '})}), null);
});

test('enum evidence groups equal sets without changing display order or losing sources', () => {
  const values = Object.freeze(['Beta', 'Alpha', 'Beta']);
  const facts = [
    {source: 'a', scope: 'x', values},
    {source: 'b', scope: 'x', values: ['Alpha', 'Beta']},
    {source: 'c', scope: 'y', values: ['Alpha']},
  ];
  const audit = () => core.groupEvidence(facts, f => core.enumSetKey(f.values), f => f.scope);
  const {groups, byScope} = audit();
  assert.deepEqual(Array.from(groups.get(core.enumSetKey(values))), ['a', 'b']);
  assert.equal(core.hasConflict(byScope), false);
  facts[2].scope = 'x';
  assert.equal(core.hasConflict(audit().byScope), true);
});

test('enum set keys honor adapter rules and preserve exact member boundaries', () => {
  const split = report => core.splitEnumList(report, ch => ch === '+');
  const normalize = (part, report) => {
    if (part === '?') return [];
    if (report === 'Pair') return ['A', 'B'];
    return part;
  };
  const key = reports => core.enumSetKey(reports, split, normalize);
  assert.equal(key(['B+A', 'Pair', '?']), core.enumSetKey(['A', 'B']));
  assert.equal(key(['?', ' ']), core.enumSetKey([]));
  assert.notEqual(key(['A+B']), key(['A+b']));
  assert.notEqual(core.enumSetKey(['A|B', 'C']), core.enumSetKey(['A', 'B|C']));
  assert.notEqual(core.enumSetKey(['A/B']), core.enumSetKey(['A', 'B']));
});

test('individual members and saved compound choices match exactly', () => {
  const choices = ['Alpha', 'Beta', 'Gamma', 'Delta/Echo', 'Foxtrot/Golf'];
  const all = choices.join(' / ');
  const members = core.enumMembers([all, choices[1]], core.splitEnumList, part => part);
  assert.deepEqual(Array.from(members), choices);
  for (const choice of choices) assert.ok(core.matchesEnum([choice], members));
  assert.equal(core.matchesEnum([all], [choices[1]]), false);
  assert.ok(core.matchesEnum([all], members, [all]));
  assert.equal(core.matchesEnum([all], members, choices), false);
  assert.equal(core.matchesEnum(['Alpha'], ['Alpha Beta']), false);
});

test('an adapter can expand qualified choices for filtering alone', () => {
  const terms = Object.freeze(['Alpha*', 'Beta']);
  const expanded = core.enumMembers(terms, term => [term],
    term => [term, term.replace(/\*$/, '')]);
  assert.ok(core.matchesEnum(['Alpha'], expanded));
  assert.ok(core.matchesEnum(['Alpha*'], expanded));
  assert.equal(core.matchesEnum(['Beta*'], expanded), false);
  assert.equal(core.matchesEnum(['Alpha'], terms), false);
  assert.equal(core.matchesEnum(['Alpha / Beta'], expanded, ['Alpha* / Beta']), false);
});

test('each part can yield zero, one or many facets using its original report', () => {
  const reports = [' A&amp;B ', 'B;C;D', 'A'];
  const split = report => core.splitEnumList(report, ch => ch === '&');
  const calls = [];
  const members = core.enumMembers(reports, split, (part, report) => {
    calls.push([part, report]);
    if (report === reports[0]) return [part, '', null, ' ', 'Both', part];
    if (part === 'C') return [];
    if (part === 'D') return undefined;
    return part === 'A' ? 'Single' : part;
  });
  assert.deepEqual(calls, [
    ['A', reports[0]], ['B', reports[0]], ['B', reports[1]],
    ['C', reports[1]], ['D', reports[1]], ['A', reports[2]],
  ]);
  assert.deepEqual(Array.from(members), ['A', 'Both', 'B', 'Single']);
  assert.deepEqual(Array.from(core.enumMembers(['X'], split, () => '')), []);
});

test('defaults preserve compact names and numbers while fields can add separators', () => {
  const report = 'A/B ／ C; D (A, B / C), 1,000 / E+F & G';
  assert.deepEqual(Array.from(core.splitEnumList(report)),
    ['A/B', 'C', 'D (A, B / C)', '1,000', 'E+F & G']);
  assert.deepEqual(Array.from(core.splitEnumList('A+B / C', ch => ch === '+')), ['A', 'B', 'C']);
  const boundary = (ch, text, start, i) => ch === '+' ? i > start && i + 1 < text.length
    : ch === '/' ? text.slice(start, i) === 'C' : '&,:'.includes(ch);
  assert.deepEqual(Array.from(core.splitEnumList('A＋B＆C/D/E:1,2&nbsp;/&nbsp;F+', boundary)),
    ['A', 'B', 'C', 'D/E', '1', '2', 'F+']);
});

test('nested groups shield every separator from the field callback', () => {
  const group = '(A+B [C&D / E], F; G] : H)';
  const wide = '（J【K/L】＆M）';
  const seen = [];
  const parts = core.splitEnumList(group + '::' + wide, ch => {
    seen.push(ch);
    return true;
  });
  assert.deepEqual(seen, [':', ':']);
  assert.deepEqual(Array.from(parts), [group, '（J【K/L】&M）']);
});

test('market evidence separates missing values, known negatives and withheld reports',()=>{
  const fields=Object.fromEntries(Object.keys(core.vehicleFields).map(key=>[key,'local_'+key]));
  const rows=[{id:'A',local_seats:[5],local_sentry:[false]},{id:'B',local_seats:[7]}];
  const model=core.evidenceCatalogue({market:'demo',fields,identify:r=>r.id,
    read:(row,name)=>({values:row[name]||[],conflict:name==='local_seats'&&row.id==='A',
      applicable:name!=='local_drag_cd'}),
    reports:(r,f)=>f==='local_city_noa'?[{source:'supplier',value:true,status:'held'}]:[]});
  const stats=new Map(model.coverage(rows).map(s=>[s.field,s]));
  assert.equal(stats.get('sentry').observed,1);
  assert.equal(stats.get('seats').counts.conflict,1);
  assert.equal(stats.get('city_noa').observed,0);
  assert.equal(stats.get('drag_cd').missingRate,null);
  const snapshot=model.snapshot(rows);
  assert.equal(snapshot.variants[1].cells.city_noa.status,'unknown');
  assert.equal(snapshot.variants[1].cells.city_noa.evidence[0].status,'held');
  assert.equal(snapshot.variants[0].identity,'A');
  assert.throws(()=>model.coverage([{local_length_mm:['0']}]),/Invalid/);
  const counts=core.sourceCoverage([['a','a'],['a','b'],['a','b','c']],['a','b'],r=>r);
  assert.equal(counts.perSource.a,3);
  assert.equal(counts.twoSource,1);
  assert.equal(counts.threeSource,1);
  assert.equal(core.sourceCoverage([1],['a'],()=>['a'],()=>2).twoSource,1);
});

test('shared shell, controls and result lifecycle preserve state across mode switches',()=>{
  const elements=new Map();
  const slots=new Set(['catalogueTools','catalogueCards','catalogueTable']);
  function collect(node) {
    if (node.id) elements.set(node.id,node);
    node.children.forEach(collect);
  }
  const doc={getElementById:id=>elements.get(id),createElement:tag=>{
    const el=control(tag);
    el.append=(...nodes)=>nodes.forEach(n=>el.appendChild(n));
    return el;
  },querySelector:key=>slots.has(key.split('#')[1]) ? {replaceWith:(...nodes)=>nodes.forEach(collect)} : null};
  core.catalogueShell(doc,{label:(el,key)=>el.textContent=key,search:'find',cards:'results',reset:'reset'});
  assert.equal(elements.get('tableBody').tag,'tbody');
  assert.equal(elements.get('exportCsv').textContent,'exportCsv');
  const events=[];
  let table=false;
  const app=core.catalogueApp({
    configure(){events.push('setup')}, layout(){},filters(){},columnsPanel(){},sort(){},history(){},
    query(){events.push('query');return {exact:[1]}},group:rows=>rows,columns:(_,edit)=>({columns:['x'],keepHeader:edit}),
    overview(){events.push('summary')},tableMode:()=>table,cards(){events.push('cards')},
    table(rows,cols,keep){events.push(keep?'edit':'table')}
  });
  core.bindCatalogue(doc,{mode:value=>{table=value==='table';app.redraw()},search:value=>events.push(value)});
  elements.get('centerMode').fire('click');
  elements.get('tableMode').fire('click');
  app.render(true);
  elements.get('globalSearch').value='test';
  elements.get('globalSearch').fire('input');
  assert.deepEqual(events,['setup','query','summary','cards','setup','query','summary','table','query','summary','edit','test']);
});

test('catalogue projection checks newly restored facts before indexing',()=>{
  const data=[{id:1,range:999},{id:2,range:320},{id:3,range:0},{id:4,range:250}];
  const result=core.buildInventory(data,3,{
    prepare:r=>({...r}),months:r=>[r.id],listed:(r,month,dates)=>dates[0]<=month,
    exclude:r=>core.belowRangeLimit([r.range],300,999),
    corroborate(rows){assert.equal(rows.length,3);rows[0].range=300;},
    index:(row,current,dates)=>row.id*10+dates[0]
  });
  assert.deepEqual(Array.from(result),[22,33]);
  assert.equal(data[0].range,999);
  assert.equal(core.belowRangeLimit([0,null,NaN,-1,999],300,999),false);
  assert.equal(core.belowRangeLimit([250,400],300,999),false);
  assert.equal(core.belowRangeLimit([250,999],300,999),true);
  const rows=[['a','a','b'],['a','c']];
  assert.deepEqual(Object.fromEntries(core.choiceCounts(rows,x=>x,{accept:v=>v!=='c'})),{a:2,b:1});
  assert.equal(core.choiceCounts(rows,x=>x,{limit:2}).size,0);
  assert.deepEqual({...core.coverageProfile([{known:0},{known:1,sheetOnly:1},{known:3}],3)},
    {reported:2,known:4,majority:1,sheetOnly:1,mean:4/3});
});

test('local evidence keys, inapplicable fields and new datasets preserve the shared export',()=>{
  const fields=Object.fromEntries(Object.keys(core.vehicleFields).map(k=>[k,'alias_'+k]));
  let locals=['alias_length_mm','length_mm','__proto__','code'];
  const model=core.evidenceCatalogue({market:'T',fields,localFields:()=>locals,identify:r=>r.id,
    unit:f=>f==='length_mm'?'mm':null,
    read:(row,f)=>({values:row.values[f]??[],applicable:row.valid}),reports:()=>[]});
  const rows=[{id:'1',values:{length_mm:[0],code:[false]},valid:true},{id:'2',values:{},valid:false}];
  assert.equal(model.definitions().size,18);
  assert.equal(model.coverage(rows,'local:code')[0].observed,1);
  assert.equal(model.coverage(rows,'local:code')[0].total,1);
  const snapshot=model.snapshot(rows,'local:length_mm');
  assert.equal(snapshot.units['local:length_mm'],'mm');
  assert.equal(snapshot.variants[0].cells['local:length_mm'].values[0],0);
  assert.equal(snapshot.variants[1].cells['local:length_mm'].status,'inapplicable');
  assert.equal(Object.keys(model.snapshot(rows).fields).length,15);
  locals=[];
  assert.throws(()=>model.snapshot(rows,'local:code'),/Unknown evidence field/);
});

test('common page sections project market controls and resolve a shared control map',()=>{
  const elements=new Map();
  function collect(n) {
    if(n.id){assert.ok(!elements.has(n.id),n.id);elements.set(n.id,n);}
    n.children.forEach(collect);
  }
  const layout=new Set(['catalogueConditions','catalogueSelected','cataloguePaging','catalogueSidebar']);
  const doc={getElementById:id=>elements.get(id),createElement(tag){
    const node=control(tag);
    node.append=(...nodes)=>nodes.forEach(n=>node.appendChild(n));
    Object.defineProperty(node,'childElementCount',{get:()=>node.children.length});
    return node;
  },querySelector:key=>layout.has(key.split('#')[1])?{
    content:{querySelector:id=>id.includes('fieldInputs')?{content:{id:'custom',children:[]}}:null},
    replaceWith:(...nodes)=>nodes.forEach(collect)}:null};
  core.catalogueShell(doc,{label:(node,key)=>node.textContent=key,layout:{hideClear:true,note:'note'}});
  const els=core.catalogueElements(doc,['custom']);
  assert.equal(els.custom.id,'custom');
  assert.equal(els.clearFieldFilters.hidden,true);
  assert.equal(elements.get('coreNote').textContent,'note');
  assert.equal(els.toggleHistoryPanel['aria-controls'],'historyBody');
  assert.equal(els.pageSize.value,'200');
  assert.equal(els.pageSizeToggle['aria-haspopup'],'listbox');
  assert.equal(els.pageSizeMenu.hidden,true);
  assert.deepEqual(els.pageSizeMenu.children.map(o=>o.dataset.pageSize),['20','50','100','200','500','1000']);
  assert.equal(els.centerConditionList.className,'center-condition-list');
});

function control(tag) {
  const listeners = {};
  return {tag, children: [], dataset: {}, style: {}, classList: {add(){},remove(){},toggle(){}},
    addEventListener(key, fn) { (listeners[key] ??= []).push(fn); },
    fire(key, obj = {}) { for (const fn of listeners[key] || []) fn({target:this, preventDefault(){}, ...obj}); },
    setAttribute(name, value) { this[name]=value; },
    appendChild(n) {this.children.push(n);n.parentNode=this;},
    set textContent(text) { this.text = text; this.children = []; },
    get textContent() { return this.text; }};
}

test('shared page navigation clamps, switches modes and accepts only whole sizes', () => {
  const els = Object.fromEntries(['tablePager','prevPage','nextPage','goPage','tableDisplayMode',
    'pageJump','pageInfo','pageSize','applyPageSize'].map(id=>[id,control(id)]));
  const view = core.pageWindow(25,99,10,false);
  assert.deepEqual({...view},{count:3,page:3,start:20,end:25});
  assert.equal(core.pageWindow(0,-1,10,true).count,1);
  core.renderPager(els,view,false,'last');
  const changes = [];
  const set = value => changes.push(value);
  core.bindPager(els,{current:()=>({page:3,size:10}),go:set,resize:set,display:set});
  els.pageJump.value='80'; els.goPage.fire('click');
  els.pageSize.value='0.5'; els.pageSize.fire('change');
  assert.equal(els.pageSize.value,'10');
  els.pageSize.value='50'; els.pageSize.fire('keydown',{key:'Enter'});
  els.tableDisplayMode.value='all'; els.tableDisplayMode.fire('change');
  assert.deepEqual(changes,[3,50,true]);
});

test('verified loads preserve part order, reject corruption and require exact byte ranges',async()=>{
  const api=vm.runInNewContext(fs.readFileSync('catalogue.js','utf8')+'\nCarsCore',{TextDecoder});
  const crypto=require('node:crypto');
  const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
  const chunks=[Buffer.from('[{"a":1}]'),Buffer.from('[{"a":2}]')];
  const parts=chunks.map((data,i)=>({path:String(i),rowCount:1,size:data.length,sha256:hash(data)}));
  const policy={subtle:crypto.webcrypto.subtle,pathAllowed:path=>/^\d$/.test(path),
    read:async path=>new Response(chunks[Number(path)])};
  const rows=await api.verifiedParts(parts,2,policy);
  assert.deepEqual(Array.from(rows,row=>row.a),[1,2]);
  await assert.rejects(api.verifiedParts(parts,1,policy),/count/);
  await assert.rejects(api.verifiedParts([parts[0],parts[0]],2,policy),/descriptor/);
  await assert.rejects(api.verifiedParts(parts,2,{...policy,read:async()=>new Response(chunks[1])}),/checksum/);
  const data=Buffer.from('{"value":19}');
  const range=start=>new Response(data.slice(start,start+5),{status:206,headers:{
    'Content-Range':'bytes '+start+'-'+(Math.min(start+5,data.length)-1)+'/'+data.length}});
  const opts={size:data.length,maxBytes:100,blockSize:5,digest:hash(data),subtle:policy.subtle,read:range};
  assert.equal((await api.verifiedRanges(range(0),opts)).value,19);
  assert.equal((await api.verifiedRanges(new Response(data),opts)).value,19);
  await assert.rejects(api.verifiedRanges(range(0),{...opts,read:()=>range(0)}),/range/);
  await assert.rejects(api.verifiedRanges(range(0),{...opts,read:()=>new Response(data)}),/Incomplete/);
  await assert.rejects(api.verifiedRanges(range(0),{...opts,maxBytes:2}),/size/);
  await assert.rejects(api.verifyAsset(data,data.length,hash(data),null),/WebCrypto/);
});

test('grid shares header structure, pagination and focus-safe refresh across field shapes',()=>{
  const doc={createElement:control}, els={tableHead:control('thead'),tableBody:control('tbody'),
    carTable:control('table'),emptyState:control('div'),tableRenderStatus:control('span')};
  let active=true;
  const columns=[{key:'price'}], keyOf=c=>c.key;
  const header=cols=>core.columnHeaders(doc,els.tableHead,cols,{
    path:()=>[{id:'A',label:'A'},{id:'a',label:'a'}],classes:()=>'',keyOf,
    sort:(f,{name})=>{name.textContent=f.key;},filter:(_,th)=>th.appendChild(control('input'))
  });
  const policy={page:2,size:1,all:false,keyOf,active:()=>active,header,
    plan:()=>({widths:{price:81},denseColumns:new Set()}),progress(){},schedule(){},
    cell:(row,column)=>{const td=control('td');td.textContent=row[column.key];return td;}};
  const data=[{price:10},{price:12}];
  assert.equal(core.renderGrid(doc,els,data,columns,policy).page,2);
  assert.equal(els.tableHead.children.length,4);
  const editor=els.tableHead.children[3].children[0];
  assert.equal(editor.style.width,'81px');
  assert.equal(els.tableBody.children[0].children[0].textContent,12);
  core.renderGrid(doc,els,data,columns,{...policy,keepHeader:true});
  assert.equal(els.tableHead.children[3].children[0],editor);
  const nested=core.renderGrid(doc,els,[],columns,{...policy,header:()=>{active=false;}});
  assert.equal(nested,null);
  assert.equal(els.tableBody.children.length,1);
  active=true;
  core.renderGrid(doc,els,data,columns,{...policy,pause:()=> 'hidden'});
  assert.equal(els.tableBody.children.length,0);
  assert.equal(els.tableRenderStatus.textContent,'hidden');
});

test('grouped columns restart at parent changes and suspended frames cannot append stale rows', () => {
  const doc = {createElement:control};
  const rows = core.groupHeaders(doc,['A','A','B','A'],major=>[
    {id:major,label:major},{id:1,label:'sub'}]);
  for (const row of rows) assert.deepEqual(Array.from(row.children,x=>x.colSpan),[2,1,1]);
  const body = control('body'), frames = [];
  let active = true;
  core.renderRows(doc,body,Array(250).fill(0),['x'],{cell:()=>control('td'),active:()=>active,
    schedule:fn=>frames.push(fn),progress(){}});
  assert.equal(body.children.length,100);
  active=false;
  frames.shift()();
  assert.equal(body.children.length,100);
});

test('planned batches size leaf headers, preserve cell contents and fit only new rows', () => {
  const frames = [], progress = [];
  let visits = 0;
  const doc = {createElement(tag) {
    const node = control(tag);
    if (tag === 'tr') node.querySelectorAll = selector => {
      assert.equal(selector, '.dense-cell-scroll');
      visits++;
      return [];
    };
    if (tag === 'div') node.appendChild = child => {
      assert.equal(child.parentNode.children.shift(), child);
      node.children.push(child);
      child.parentNode = node;
    };
    return node;
  }};
  const body = control('tbody'), table = control('table');
  body.getBoundingClientRect = () => ({});
  body.style.setProperty = (key, value) => { body.style[key] = value; };
  table.classList.toggle = (key, on) => { table[key] = on; };
  const head = {rows: Array.from({length: 4}, () => ({cells: [control('th'), control('th')]}))};
  const columns = [{id: 'name'}, {id: 'list'}];
  const rows = Array.from({length: 101}, (_, i) => ({name: 'item', list: i ? 'a\nb\nc' : 'a\nb'}));
  const plan = core.tablePlan(['name', 'list'], rows, 400, {
    identity: 'name', read: (row, key) => ({text: row[key]}),
  });
  function cell(row, column) {
    const td = control('td');
    td.classList.add = name => { td.className = name; };
    Object.defineProperty(td, 'firstChild', {get: () => td.children[0]});
    td.querySelector = () => td.children.find(child => child.className === 'dense-cell-scroll');
    for (const value of row[column.id].split('\n')) td.appendChild(control(value));
    td.childElementCount = td.children.length;
    return td;
  }
  const layout = {head, table, plan, keyOf: field => field.id};
  const options = {active: () => true, cell, layout, schedule: fn => frames.push(fn),
    progress: count => progress.push([count, visits])};
  core.renderRows(doc, body, rows, columns, options);
  assert.equal(body.style['--dense-scroll-max'], plan.scrollCapPx + 'px');
  assert.equal(body.style['--dense-scroll-max-mobile'], plan.scrollCapMobilePx + 'px');
  assert.equal(table['table-fit-content'], plan.fitContent);
  const width = plan.widths.list + 'px';
  assert.deepEqual(head.rows.map(line => line.cells[1].style.width), [undefined, undefined, width, width]);
  assert.equal(body.children[0].children[1].children.length, 2);
  const [name, list] = body.children[1].children;
  assert.equal(name.className, undefined);
  assert.equal(list.style.width, width);
  assert.equal(list.className, 'col-dense-value');
  assert.equal(list.children.length, 1);
  assert.equal(list.firstChild.className, 'dense-cell-scroll');
  assert.deepEqual(list.firstChild.children.map(child => child.tag), ['a', 'b', 'c']);
  frames.shift()();
  assert.deepEqual(progress, [[100, 100], [101, 101]]);

  core.renderRows(doc, body, [rows[1]], ['name', 'list'], {
    ...options, cell: (row, key) => cell(row, {id: key}),
    layout: {head, table, plan, shouldScroll: () => false},
  });
  assert.equal(body.children[0].children[1].children.length, 3);
});

test('search waits for composition, panel redraws do not duplicate handlers', () => {
  const input=control('input'), panel=control('aside'), toggle=control('button'), values=[];
  core.bindSearch(input,v=>values.push(v));
  input.fire('compositionstart'); input.value='a'; input.fire('input');
  input.value='ab'; input.fire('compositionend');
  assert.deepEqual(values,['ab']);
  for (let i=0;i<2;i++) core.bindPanel(toggle,panel,()=>{});
  toggle.fire('click');
  assert.equal(panel.hidden,true);
  assert.equal(toggle['aria-expanded'],'false');
});

test('sort editor edits priorities, moves levels and prevents missing fields', () => {
  const levels=[{field:'a'},{field:'b'}];
  const els={customSortLevels:control('list'),addSortLevel:control('add'),clearSortLevels:control('clear')};
  core.renderSortEditor({createElement:control},els,levels,{
    labels:{},next:()=>null,fields(){},read:()=>'',write:(l,v)=>{l.text=v;},changed(){}});
  assert.ok(els.addSortLevel.disabled);
  const controls=els.customSortLevels.children[1].children;
  const area=controls[2].children[0];
  area.value='first';area.fire('input');
  controls.find(b=>b.dataset.role==='up').fire('click');
  assert.equal(levels[0].field,'b');
  assert.equal(levels[0].text,'first');
});

test('copy selection protects formulas, ignores native selections and resets on Escape', () => {
  const doc=control('doc'),win=control('win'),body=control('body'),status=control('label');
  const row={parentNode:body,sectionRowIndex:0};
  row.cells=['+1','a\tb'].map((text,cellIndex)=>({...control('td'),cellIndex,parentNode:row,text,
    closest(selector){return selector==='td' ? this : null;}}));
  body.rows=[row];status.textContent='ready';
  const selection={isCollapsed:true,removeAllRanges(){}};
  win.getSelection=()=>selection;
  core.bindGrid(doc,win,body,{read:c=>c.text,status,describe:(r,c)=>r+'x'+c});
  doc.fire('mousedown',{target:row.cells[1],button:0});
  doc.fire('mousemove',{target:row.cells[0],buttons:1});
  doc.fire('mouseup');
  assert.equal(status.textContent,'1x2');
  const clipboard=[], copy=()=>doc.fire('copy',{clipboardData:{setData:(k,v)=>clipboard.push(v)}});
  selection.isCollapsed=false;copy();
  selection.isCollapsed=true;copy();
  doc.fire('keydown',{key:'Escape'});copy();
  assert.deepEqual(clipboard,["'+1\t\"a\tb\""]);
  assert.equal(status.textContent,'ready');
  assert.equal(core.csvText([{field:'a,"b"'}],['field'],(row,k)=>row[k]),'\ufefffield\r\n"a,""b"""');
});

test('seriesTitle merges brand and series without duplicating prefixes across languages', () => {
  assert.equal(core.seriesTitle('Alpha', 'Model S'), 'Alpha Model S');
  assert.equal(core.seriesTitle('Alpha', 'Alpha Model S'), 'Alpha Model S');
  assert.equal(core.seriesTitle('Alpha', 'alpha-model-s'), 'alpha-model-s');
  assert.equal(core.seriesTitle('Alpha Motor', 'AM-7', { aliases: ['AM'] }), 'AM-7');
  assert.equal(core.seriesTitle('星途', '瑶光'), '星途 瑶光');
  assert.equal(core.seriesTitle('星途', '星途瑶光'), '星途瑶光');
  assert.equal(core.seriesTitle('-', 'Solo'), 'Solo');
  assert.equal(core.seriesTitle('BrandOnly', ''), 'BrandOnly');
  assert.equal(core.seriesTitle('-', '-'), '');
});

test('seriesRangeText and seriesSummary format single values, ranges and omit absent optional attributes', () => {
  assert.equal(core.seriesRangeText([4820, 4820], { unit: 'mm' }), '4820mm');
  assert.equal(core.seriesRangeText([4850, 4820, 4835], { unit: 'mm' }), '4820-4850mm');
  assert.equal(core.seriesRangeText([null, '', '-', true, NaN]), '');
  assert.equal(core.seriesRangeText([0, 5.4, 5.8], { accept: n => n > 0, unit: 'm' }), '5.4-5.8m');
  assert.equal(core.seriesRangeText([0.231, 0.234], { format: n => n.toFixed(2) }), '0.23');

  const skus = [
    { length: 4900, width: 1920, height: 1450, drag: 0.21, turn: 5.5, trunk: 520, frunk: null, energy: 'BEV' },
    { length: 4900, width: 1920, height: 1475, drag: 0.21, turn: 5.8, trunk: [520, 1400], frunk: '', energy: 'BEV' },
  ];
  const specs = [
    { key: 'length', label: 'Length', read: r => r.length, unit: 'mm' },
    { key: 'width', label: 'Width', read: r => r.width, unit: 'mm' },
    { key: 'height', label: 'Height', read: r => r.height, unit: 'mm' },
    { key: 'drag', label: 'Drag', read: r => r.drag },
    { key: 'turn', label: 'Turn', read: r => r.turn, unit: 'm' },
    { key: 'trunk', label: 'Trunk', read: r => r.trunk, unit: 'L' },
    { key: 'frunk', label: 'Frunk', read: r => r.frunk, unit: 'L', accept: n => n > 0 },
    { key: 'energy', label: 'Energy', kind: 'enum', read: r => r.energy },
  ];
  assert.deepEqual(Array.from(core.seriesSummary(skus, specs), item => ({ ...item })), [
    { key: 'length', label: 'Length', text: '4900mm' },
    { key: 'width', label: 'Width', text: '1920mm' },
    { key: 'height', label: 'Height', text: '1450-1475mm' },
    { key: 'drag', label: 'Drag', text: '0.21' },
    { key: 'turn', label: 'Turn', text: '5.5-5.8m' },
    { key: 'trunk', label: 'Trunk', text: '520-1400L' },
    { key: 'energy', label: 'Energy', text: 'BEV' },
  ]);

  const withFrunk = [...skus, { ...skus[0], frunk: 65 }];
  const frunkChip = Array.from(core.seriesSummary(withFrunk, specs)).find(item => item.key === 'frunk');
  assert.deepEqual({ ...frunkChip }, { key: 'frunk', label: 'Frunk', text: '65L' });
});

test('arrangeColumns consolidates existing parent groups and preserves canonical order across markets', () => {
  const paths = {
    model: [{ id: 'base', label: 'Base' }, { id: 'identity', label: 'Identity' }],
    length: [{ id: 'body', label: 'Body' }, { id: 'size', label: 'Dimensions' }],
    width: [{ id: 'body', label: 'Body' }, { id: 'size', label: 'Dimensions' }],
    height: [{ id: 'body', label: 'Body' }, { id: 'size', label: 'Dimensions' }],
    wheelbase: [{ id: 'body', label: 'Body' }, { id: 'size', label: 'Dimensions' }],
    boot: [{ id: 'body', label: 'Body' }, { id: 'cargo', label: 'Cargo' }],
    power: [{ id: 'powertrain', label: 'Powertrain' }, { id: 'motor', label: 'Motor' }],
    drag: [{ id: 'body', label: 'Body' }, { id: 'aero', label: 'Aero' }],
  };
  const canonical = ['model', 'length', 'width', 'height', 'wheelbase', 'drag', 'boot', 'power'];
  // Promoted filter columns put length/height before powertrain, then user checks width/boot/wheelbase later.
  const selected = ['model', 'length', 'height', 'power', 'width', 'boot', 'wheelbase', 'drag'];
  const groupedAll = Array.from(core.arrangeColumns(selected, c => paths[c], {
    order: canonical,
    pinned: c => c === 'model',
  }));
  assert.deepEqual(groupedAll, ['model', 'length', 'width', 'height', 'wheelbase', 'boot', 'drag', 'power']);

  const groupedLeaf = Array.from(core.arrangeColumns(selected, c => paths[c], {
    order: new Map(canonical.map((k, i) => [k, i])),
    groupBy: 'leaf',
  }));
  assert.deepEqual(groupedLeaf, ['model', 'length', 'width', 'height', 'wheelbase', 'power', 'boot', 'drag']);

  // Verify renderGrid applies arrange before groupHeaders and row cells so headers never duplicate.
  const doc = { createElement: tag => control(tag) };
  const head = control('thead'), body = control('tbody'), table = control('table'), emptyState = control('div');
  const seenHeaderCols = [];
  core.renderGrid(doc, { tableHead: head, tableBody: body, carTable: table, emptyState },
    [{ model: 'M1', length: 4800, width: 1900, height: 1450, power: 200 }],
    ['model', 'length', 'height', 'power', 'width'],
    {
      page: 1, size: 10, all: false, active: () => true,
      arrange: cols => core.arrangeColumns(cols, c => paths[c], { order: canonical }),
      plan: cols => ({ widths: Object.fromEntries(cols.map(c => [c, 80])), denseColumns: new Set(), fitContent: false, tableWidth: cols.length * 80 }),
      header: cols => {
        seenHeaderCols.push(...cols);
        head.textContent = '';
        for (const row of core.groupHeaders(doc, cols, c => paths[c])) head.appendChild(row);
      },
      cell: (row, col) => { const td = control('td'); td.textContent = String(row[col]); return td; },
      progress: () => {},
      schedule: fn => fn(),
    });
  assert.deepEqual(seenHeaderCols, ['model', 'length', 'width', 'height', 'power']);
  const majorCells = head.children[0].children.map(th => [th.textContent, th.colSpan]);
  assert.deepEqual(majorCells, [['Base', 1], ['Body', 3], ['Powertrain', 1]]);
  assert.deepEqual(body.children[0].children.map(td => td.textContent), ['M1', '4800', '1900', '1450', '200']);
});

test('columnTree renders tri-state group toggles for major, minor and nested family groups', () => {
  const doc = { createElement: tag => control(tag) };
  const target = control('div');
  const groups = [
    {
      major: 'cost', majorLabel: 'Maintenance & Cost',
      minor: 'warranty', minorLabel: 'Warranty',
      columns: ['vehicle_warranty', 'battery_warranty'],
    },
    {
      major: 'cost', majorLabel: 'Maintenance & Cost',
      minor: 'charging', minorLabel: 'Charging',
      columns: ['fast_charge', 'slow_charge', 'locked_col'],
      nested: true,
    },
  ];
  const checked = new Set(['vehicle_warranty', 'locked_col']);
  const batchCalls = [];
  const makeLeaf = col => {
    const label = doc.createElement('label');
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.dataset.column = col;
    box.checked = checked.has(col);
    box.disabled = col === 'locked_col';
    label.appendChild(box);
    return label;
  };
  core.columnTree(doc, target, groups, {
    title: (node, g) => { node.textContent = g.majorLabel; },
    subtitle: (node, g, n) => { node.textContent = `${g.minorLabel} (${n})`; },
    populate: (container, g) => {
      if (!g.nested) {
        for (const col of g.columns) container.appendChild(makeLeaf(col));
        return;
      }
      const fam = doc.createElement('details');
      fam.className = 'column-family';
      const sum = doc.createElement('summary');
      sum.textContent = 'AC/DC';
      fam.appendChild(sum);
      for (const col of g.columns) fam.appendChild(makeLeaf(col));
      container.appendChild(fam);
    },
    onToggle: (cols, next, meta) => {
      batchCalls.push({ cols: [...cols], next, level: meta.level });
      for (const col of cols) {
        if (next) checked.add(col);
        else checked.delete(col);
      }
    },
  });

  const section = target.children[0];
  const majorToggle = section.children[0].children[0];
  const warrantyToggle = section.children[1].children[0].children[0];
  const chargingToggle = section.children[2].children[0].children[0];
  const familyToggle = section.children[2].children[1].children[0].children[0];

  assert.equal(majorToggle.dataset.groupLevel, 'major');
  assert.equal(majorToggle.checked, false);
  assert.equal(majorToggle.indeterminate, true);
  assert.equal(warrantyToggle.checked, false);
  assert.equal(warrantyToggle.indeterminate, true);
  assert.equal(chargingToggle.checked, false);
  assert.equal(chargingToggle.indeterminate, true);
  assert.equal(familyToggle.dataset.groupLevel, 'family');
  assert.equal(familyToggle.indeterminate, true);

  // Toggling major checks all unchecked mutable leaves across every minor/family group.
  let propagated = false;
  target.addEventListener('change', () => { propagated = true; });
  majorToggle.checked = true;
  majorToggle.fire('change', { stopPropagation() { propagated = false; } });
  assert.equal(propagated, false);
  assert.deepEqual(batchCalls[0], {
    cols: ['battery_warranty', 'fast_charge', 'slow_charge'],
    next: true,
    level: 'major',
  });
  assert.equal(majorToggle.checked, true);
  assert.equal(majorToggle.indeterminate, false);
  assert.equal(warrantyToggle.checked, true);
  assert.equal(chargingToggle.checked, true);
  assert.equal(familyToggle.checked, true);

  // Unchecking family group leaves locked_col checked and puts major/charging into indeterminate.
  familyToggle.checked = false;
  familyToggle.fire('change', { stopPropagation() {} });
  assert.deepEqual(batchCalls[1], { cols: ['fast_charge', 'slow_charge'], next: false, level: 'family' });
  assert.equal(familyToggle.checked, false);
  assert.equal(familyToggle.indeterminate, true);
  assert.equal(majorToggle.checked, false);
  assert.equal(majorToggle.indeterminate, true);

  // Fallback mode without onToggle notifies each leaf checkbox directly (CN/AU compatibility).
  const fallbackEvents = [];
  const target2 = control('div');
  target2.addEventListener('change', ev => {
    if (ev.target?.dataset?.column) fallbackEvents.push([ev.target.dataset.column, ev.target.checked]);
  });
  core.columnTree(doc, target2, [groups[0]], {
    title: (node, g) => { node.textContent = g.majorLabel; },
    subtitle: (node, g) => { node.textContent = g.minorLabel; },
    populate: (container, g) => {
      for (const col of g.columns) {
        const lbl = makeLeaf(col);
        lbl.children[0].checked = false;
        container.appendChild(lbl);
      }
    },
  });
  const minorBox = target2.children[0].children[1].children[0].children[0];
  minorBox.checked = true;
  minorBox.fire('change', { stopPropagation() {} });
  assert.deepEqual(fallbackEvents, [['vehicle_warranty', true], ['battery_warranty', true]]);
});

test('page size defaults to 200 and steps through 20, 50, 100, 200, 500, 1000 via keys, spinner and menu', () => {
  assert.equal(core.DEFAULT_PAGE_SIZE, 200);
  assert.deepEqual([...core.DEFAULT_PAGE_SIZES], [20, 50, 100, 200, 500, 1000]);
  assert.equal(core.stepPageSize(200, 1), 500);
  assert.equal(core.stepPageSize(500, 1), 1000);
  assert.equal(core.stepPageSize(1000, 1), 1000);
  assert.equal(core.stepPageSize(200, -1), 100);
  assert.equal(core.stepPageSize(100, -1), 50);
  assert.equal(core.stepPageSize(50, -1), 20);
  assert.equal(core.stepPageSize(20, -1), 20);
  assert.equal(core.stepPageSize(150, 1), 200);
  assert.equal(core.stepPageSize(150, -1), 100);
  assert.equal(core.stepPageSize(350, 1), 500);

  const doc = control('doc');
  const els = Object.fromEntries(['tablePager','prevPage','nextPage','goPage','tableDisplayMode',
    'pageJump','pageInfo','pageSize','pageSizeToggle','pageSizeMenu','applyPageSize'].map(id => [id, control(id)]));
  els.pageSize.ownerDocument = doc;
  els.pageSize.value = '200';
  els.pageSizeMenu.hidden = true;
  els.pageSizeMenu.contains = node => els.pageSizeMenu.children.includes(node);
  els.pageSizeToggle.contains = node => node === els.pageSizeToggle;
  for (const n of [20, 50, 100, 200, 500, 1000]) {
    const opt = control('button');
    opt.dataset.pageSize = String(n);
    els.pageSizeMenu.appendChild(opt);
  }

  let state = { page: 1, size: 200 };
  const resized = [];
  const drafts = [];
  core.bindPager(els, {
    current: () => state,
    go: () => {},
    resize: size => { state = { ...state, size }; resized.push(size); },
    display: () => {},
    draft: v => drafts.push(v),
  });

  // ArrowUp / ArrowDown step through presets.
  els.pageSize.fire('keydown', { key: 'ArrowUp' });
  els.pageSize.fire('keydown', { key: 'ArrowUp' });
  els.pageSize.fire('keydown', { key: 'ArrowDown' });
  assert.deepEqual(resized, [500, 1000, 500]);

  // Native spinner click (inputType: undefined) snaps immediately and suppresses duplicate trailing change.
  els.pageSize.value = '499';
  els.pageSize.fire('input', { inputType: undefined });
  els.pageSize.fire('change');
  assert.equal(els.pageSize.value, '200');
  assert.deepEqual(resized, [500, 1000, 500, 200]);

  // Keyboard typing (inputType: 'insertText') enters draft mode without snapping.
  els.pageSize.value = '201';
  els.pageSize.fire('input', { inputType: 'insertText' });
  assert.equal(els.pageSize.value, '201');
  assert.equal(drafts.at(-1), '201');
  els.pageSize.fire('keydown', { key: 'Enter' });
  assert.deepEqual(resized, [500, 1000, 500, 200, 201]);

  // Preset menu opens, highlights active, selects 500, closes on Escape/all-mode.
  els.pageSizeToggle.fire('click', { stopPropagation() {} });
  assert.equal(els.pageSizeMenu.hidden, false);
  assert.equal(els.pageSizeToggle['aria-expanded'], 'true');
  els.pageSizeMenu.fire('click', { target: els.pageSizeMenu.children[4], stopPropagation() {} });
  assert.equal(els.pageSize.value, '500');
  assert.equal(els.pageSizeMenu.hidden, true);
  assert.deepEqual(resized, [500, 1000, 500, 200, 201, 500]);

  els.pageSizeToggle.fire('click', { stopPropagation() {} });
  doc.fire('keydown', { key: 'Escape' });
  assert.equal(els.pageSizeMenu.hidden, true);

  els.pageSizeToggle.fire('click', { stopPropagation() {} });
  core.renderPager(els, core.pageWindow(1000, 1, 500, true), true, 'all');
  assert.equal(els.pageSizeToggle.disabled, true);
  assert.equal(els.pageSizeMenu.hidden, true);
});

test('fitTableViewport sets dynamic height variables from topbar, pager visibility and workspace padding', () => {
  const vars = { shell: {}, region: {} };
  const makeNode = (store, rectH, extra = {}) => ({
    ...extra,
    style: { setProperty(k, v) { store[k] = v; } },
    getBoundingClientRect: () => ({ height: rectH }),
  });
  const shell = makeNode(vars.shell, 900);
  const region = makeNode(vars.region, 800);
  const topbar = makeNode({}, 64);
  const pager = makeNode({}, 34, { hidden: false });
  const ws = makeNode({}, 850);
  let topPos = 'sticky', wsPad = '12px';
  const doc = {
    defaultView: {
      getComputedStyle: node => node === topbar ? { position: topPos }
        : node === pager ? { marginTop: '4px' } : { paddingBottom: wsPad },
    },
    querySelector: sel => ({
      '.app-shell': shell, '.table-region': region, '.topbar': topbar,
      '.table-region > .pager': pager, '.workspace': ws,
    }[sel] || null),
  };

  assert.deepEqual({ ...core.fitTableViewport(doc) }, { topbarHeight: 64, tableBelow: 52 });
  assert.equal(vars.shell['--topbar-height'], '64px');
  assert.equal(vars.shell['--table-below'], '52px');
  assert.equal(vars.region['--table-below'], '52px');

  pager.hidden = true;
  assert.deepEqual({ ...core.fitTableViewport(doc) }, { topbarHeight: 64, tableBelow: 14 });

  topPos = 'static';
  wsPad = '86px';
  assert.deepEqual({ ...core.fitTableViewport(doc) }, { topbarHeight: 0, tableBelow: 26 });
});

test('cross-market normalizers and upgraded resolveEvidence eliminate systematic false conflicts while keeping real disputes', () => {
  // Exact scaled decimal rounding refinement with <=1% guard.
  assert.equal(core.precisionRefines('66.5', '66.45'), true);
  assert.equal(core.precisionRefines('5.79', '5.785'), true);
  assert.equal(core.precisionRefines('114', '113.7'), true);
  assert.equal(core.precisionRefines('4', '4.02'), true);
  assert.equal(core.precisionRefines('130.1', '130.15'), true);
  assert.equal(core.precisionRefines('4', '4.0'), true);
  assert.equal(core.precisionRefines('66.5', '66.5'), false);
  assert.equal(core.precisionRefines('66.45', '66.5'), false);
  assert.equal(core.precisionRefines('7', '6.72'), false);
  assert.equal(core.precisionRefines('0', '0.01'), false);
  assert.equal(core.precisionRefines(true, '1.0'), false);

  // Mechanical gearbox notation canonicalization & refinement.
  assert.equal(core.normalizeTransmission('AT8'), '8AT');
  assert.equal(core.normalizeTransmission('10-speed auto'), '10AT');
  assert.equal(core.normalizeTransmission('DCT7'), '7DCT');
  assert.equal(core.normalizeTransmission('6-speed manual'), '6MT');
  assert.equal(core.normalizeTransmission('1-speed Auto'), '1-speed');
  assert.equal(core.normalizeTransmission('Single-speed'), '1-speed');
  assert.equal(core.transmissionRefines('Automatic', 'AT8'), true);
  assert.equal(core.transmissionRefines('Automatic', '1-speed Auto'), true);
  assert.equal(core.transmissionRefines('Manual', '6MT'), true);
  assert.equal(core.transmissionRefines('8AT', '7DCT'), false);

  // Metric PS vs mechanical bhp from identical integer kW.
  assert.equal(core.sameHorsepowerUnit(204, 201), true);
  assert.equal(core.sameHorsepowerUnit(95, 94), true);
  assert.equal(core.sameHorsepowerUnit(200, 190), false);
  assert.equal(core.sameHorsepowerUnit(150, 151), false);

  // Range spacing normalization.
  assert.equal(core.normalizeRangeSpacing('711 - 1580'), '711-1580');
  assert.equal(core.normalizeRangeSpacing('E - CVT'), 'E - CVT');

  // resolveEvidence + detailReadings with refines.
  const precFacts = [{ source: 'portalA', value: '66.45' }, { source: 'portalB', value: '66.5' }];
  const precDetail = core.detailReadings(precFacts, {
    identity: f => f.value, scope: () => 'battery', source: f => f.source,
    refines: core.precisionRefines,
  });
  assert.equal(precDetail.verdict, 'agreed');
  assert.equal(precDetail.warning, '');
  assert.equal(precDetail.resolution.key, '66.45');

  const ambig = core.resolveEvidence([
    { source: 'portalA', value: '66.45' },
    { source: 'portalB', value: '66.5' },
    { source: 'portalC', value: '66.52' },
  ], { identity: f => f.value, refines: core.precisionRefines });
  assert.equal(ambig.status, 'conflict');

  const txRes = core.resolveEvidence([
    { source: 'portalA', value: 'AT8' },
    { source: 'portalB', value: '8-speed auto' },
    { source: 'portalC', value: 'Automatic' },
  ], { identity: f => core.normalizeTransmission(f.value), refines: core.transmissionRefines });
  assert.equal(txRes.status, 'multi_media');
  assert.equal(txRes.key, '8AT');

  // Legacy/unattributed records never block OEM or unanimous >=2 attributed media.
  const isLegacy = f => f.source === 'legacy' || f.source === 'history';
  const oemLegacy = core.resolveEvidence([
    { source: 'oem', value: '16' },
    { source: 'history', value: '20' },
  ], { identity: f => f.value, isOem: f => f.source === 'oem', isLegacy });
  assert.equal(oemLegacy.status, 'oem_only');
  assert.equal(oemLegacy.key, '16');
  assert.equal(oemLegacy.rejected.length, 1);

  const mediaLegacy = core.resolveEvidence([
    { source: 'portalA', value: '13.2' },
    { source: 'portalB', value: '13.2' },
    { source: 'legacy', value: '13.1' },
  ], { identity: f => f.value, isLegacy });
  assert.equal(mediaLegacy.status, 'multi_media');
  assert.equal(mediaLegacy.key, '13.2');
  assert.equal(mediaLegacy.rejected.length, 1);

  const oneMediaLegacy = core.resolveEvidence([
    { source: 'portalA', value: '170' },
    { source: 'legacy', value: '176' },
  ], { identity: f => f.value, isLegacy });
  assert.equal(oneMediaLegacy.status, 'conflict');

  // Exact same multi-value set across >=2 attributed media agrees.
  const multiset = core.resolveEvidence([
    { source: 'portalA', value: '112' },
    { source: 'portalA', value: '82' },
    { source: 'portalB', value: '82' },
    { source: 'portalB', value: '112' },
  ], { identity: f => f.value });
  assert.equal(multiset.status, 'multi_media');
  assert.deepEqual([...multiset.key], ['112', '82']);

  // Clean >=2 consensus contained inside a noisy source's duplicate set resolves;
  // cleanly dissenting 3rd media still remains conflict.
  const noisy = core.resolveEvidence([
    { source: 'portalA', value: '1417' },
    { source: 'portalA', value: '1449' },
    { source: 'portalB', value: '1417' },
    { source: 'portalC', value: '1417' },
  ], { identity: f => f.value });
  assert.equal(noisy.status, 'multi_media');
  assert.equal(noisy.key, '1417');
  assert.equal(noisy.rejected.length, 1);

  const cleanDissent = core.resolveEvidence([
    { source: 'portalA', value: '1449' },
    { source: 'portalB', value: '1417' },
    { source: 'portalC', value: '1417' },
  ], { identity: f => f.value });
  assert.equal(cleanDissent.status, 'conflict');
});

test('shared semantic column exclusions and SPU card field layout map cleanly across markets', () => {
  assert.deepEqual([...core.DEFAULT_EXCLUDED_COLUMN_KEYS], ['adas_level', 'doors', 'mmwave_radar']);
  assert.deepEqual([...core.SERIES_CARD_FIELD_KEYS], [
    'length_mm', 'width_mm', 'height_mm', 'drag_cd', 'turn_radius_m', 'boot_l', 'frunk_l',
  ]);
  assert.deepEqual([...core.SERIES_CARD_EXCLUDED_KEYS], ['brand', 'vehicle_class']);

  const marketAMap = {
    adas_level: 'ad_lvl', doors: 'door_cnt', mmwave_radar: 'radar_cnt',
    brand: 'make_name', vehicle_class: 'seg_class',
    length_mm: 'len', width_mm: 'wid', height_mm: 'hgt',
    drag_cd: 'cd', turn_radius_m: 'turn_r', boot_l: 'trunk_l', frunk_l: 'front_l',
  };
  const visibleA = [...core.defaultVisibleColumns(
    ['model', 'ad_lvl', 'len', 'door_cnt', 'radar_cnt', 'extra_col'],
    id => marketAMap[id],
    { extraExcluded: ['extra_col'] },
  )];
  assert.deepEqual(visibleA, ['model', 'len']);

  // Market B omits mmwave_radar (returns undefined) and still filters mapped keys cleanly.
  const marketBMap = { doors: 'doors', brand: 'make', vehicle_class: 'body', length_mm: 'length_mm', boot_l: 'boot_l' };
  const visibleB = [...core.defaultVisibleColumns(['trim', 'doors', 'length_mm'], id => marketBMap[id])];
  assert.deepEqual(visibleB, ['trim', 'length_mm']);

  const cardA = core.seriesCardLayout(id => marketAMap[id]);
  assert.deepEqual([...cardA.fields], ['len', 'wid', 'hgt', 'cd', 'turn_r', 'trunk_l', 'front_l']);
  assert.deepEqual([...cardA.excluded], ['make_name', 'seg_class']);
  assert.equal(cardA.isExcluded('seg_class'), true);
  assert.equal(cardA.isExcluded('len'), false);

  const cardB = core.seriesCardLayout(id => marketBMap[id]);
  assert.deepEqual([...cardB.fields], ['length_mm', 'boot_l']);
  assert.equal(cardB.isExcluded('body'), true);
});


