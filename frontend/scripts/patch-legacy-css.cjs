'use strict';

// Only process the Wails client bundle, never generated blog/theme output.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
// Vite already depends on PostCSS (locked in package-lock.json).
const postcss = createRequire(require.resolve('vite/package.json'))('postcss');
const frontend = path.resolve(__dirname, '..');
const guard = '(color: color-mix(in srgb, red, transparent))';
const marker = 'legacy-webkit-color-mix-v1';

function parseColor(value) {
  const s = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map(c => c + c).join('');
    const rgb = [0,2,4].map(i => parseInt(h.slice(i,i+2),16));
    return [...rgb, h.length === 8 ? parseInt(h.slice(6),16)/255 : 1];
  }
  m = /^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*\.?\d+%?))?\s*\)$/.exec(s);
  if (m) return [Number(m[1]),Number(m[2]),Number(m[3]),m[4] ? parseFloat(m[4])/(m[4].endsWith('%')?100:1) : 1];
  if (s === 'white') return [255,255,255,1];
  if (s === 'black') return [0,0,0,1];
  if (s === 'transparent') return [0,0,0,0];
  // Tailwind static palette: absolute OKLCH (not relative color syntax).
  m = /^oklch\(\s*(\d*\.?\d+%?)\s+(\d*\.?\d+)\s+(-?\d*\.?\d+)(?:deg)?(?:\s*\/\s*(\d*\.?\d+%?))?\s*\)$/.exec(s);
  if (!m) return null;
  const l = parseFloat(m[1])/(m[1].endsWith('%')?100:1);
  const c = Number(m[2]), h = Number(m[3])*Math.PI/180;
  const a = c*Math.cos(h), b = c*Math.sin(h);
  const x=(l+.3963377774*a+.2158037573*b)**3;
  const y=(l-.1055613458*a-.0638541728*b)**3;
  const z=(l-.0894841775*a-1.291485548*b)**3;
  const rgb=[4.0767416621*x-3.3077115913*y+.2309699292*z,
    -1.2684380046*x+2.6097574011*y-.3413193965*z,
    -.0041960863*x-.7034186147*y+1.707614701*z]
    .map(v=>Math.round(255*Math.max(0,Math.min(1,v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055))));
  return [...rgb,m[4]?parseFloat(m[4])/(m[4].endsWith('%')?100:1):1];
}
function rgba(c, weight) {
  return 'rgba('+c.slice(0,3).join(',')+','+Number((c[3]*weight).toFixed(6))+')';
}
function paletteFromSources(tokens, legacy) {
  const rules = [];
  for (const css of [tokens,legacy]) {
    postcss.parse(css).walkRules(rule => {
      const colors = new Map();
      for (const d of rule.nodes || []) {
        if (d.type !== 'decl' || !d.prop.startsWith('--')) continue;
        const color = parseColor(d.value);
        if (color) colors.set(d.prop,color);
      }
      if (colors.size) rules.push({selector:rule.selector, colors});
    });
  }
  return rules;
}
function makeConverter(palette, staticColors) {
  const known = new Set(palette.flatMap(r=>[...r.colors.keys()]));
  const needed = new Map();
  function keyFor(name) {
    if (known.has(name)) return name;
    if (name.startsWith('--color-') && known.has('--'+name.slice(8))) return '--'+name.slice(8);
    if (staticColors.has(name)) return name;
    return null;
  }
  // A transparent mix preserves the nontransparent color's channels;
  // multiply its existing alpha by the color weight.
  const atom = '(var\\(\\s*--[\\w-]+\\s*(?:,\\s*(?:#[0-9a-f]{3,8}|white|black|transparent|rgba?\\([^()]*\\)|oklch\\([^()]*\\))\\s*)?\\)|#[0-9a-f]{3,8}|rgba?\\([^()]*\\)|oklch\\([^()]*\\)|white|black)';
  const pct = '(\\d*\\.?\\d+)%';
  const forward = new RegExp('color-mix\\(\\s*in\\s+(?:oklab|oklch|srgb|srgb-linear|lab|lch)\\s*,\\s*'+atom+'(?:\\s+'+pct+')?\\s*,\\s*transparent(?:\\s+'+pct+')?\\s*\\)','gi');
  const reverse = new RegExp('color-mix\\(\\s*in\\s+(?:oklab|oklch|srgb|srgb-linear|lab|lch)\\s*,\\s*transparent(?:\\s+'+pct+')?\\s*,\\s*'+atom+'(?:\\s+'+pct+')?\\s*\\)','gi');
  function replacement(match, color, a, b) {
    const p = a == null ? (b == null ? 50 : 100-Number(b)) : Number(a);
    const q = b == null ? 100-p : Number(b);
    if (p<0 || q<0 || p>100 || q>100 || p+q===0) return match;
    const weight = p/Math.max(100,p+q);
    const variable = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+?)\s*)?\)$/i.exec(color);
    if (!variable) {
      const parsed = parseColor(color);
      return parsed ? rgba(parsed,weight) : match;
    }
    const key = keyFor(variable[1]);
    const fallback = variable[2] ? parseColor(variable[2]) : null;
    if (!key) return fallback ? rgba(fallback,weight) : match;
    if (!known.has(key)) return rgba(staticColors.get(key),weight);
    const prop = '--legacy-mix-'+key.slice(2)+'-'+String(Number((weight*100).toFixed(6))).replace('.','p');
    needed.set(prop,{key,weight});
    return 'var('+prop+', '+(fallback ? rgba(fallback,weight) : variable[0])+')';
  }
  function convert(value) {
    const next = value.replace(forward,(m,c,a,b)=>replacement(m,c,a,b))
      .replace(reverse,(m,b,c,a)=>replacement(m,c,a,b));
    return next !== value && !/color-mix\s*\(/i.test(next) ? next : null;
  }
  function paletteCss() {
    const sheet = postcss.root();
    const gate = postcss.atRule({name:'supports',params:'not '+guard});
    for (const {selector,colors} of palette) {
      const rule = postcss.rule({selector});
      for (const [prop,{key,weight}] of needed) {
        if (colors.has(key)) rule.append({prop,value:rgba(colors.get(key),weight)});
      }
      if (rule.nodes.length) gate.append(rule);
    }
    sheet.append(gate);
    return sheet.toString();
  }
  return {convert,paletteCss,needed};
}
function isMixGate(node) {
  return node.type==='atrule' && node.name==='supports' &&
    /^\(\s*color\s*:\s*color-mix\([^()]*\)\s*\)$/i.test(node.params);
}
function patch(root, converter, unresolved) {
  let count=0;
  const additions=new Map();
  root.walkDecls(d=>{
    if (!/color-mix\s*\(/i.test(d.value)) return;
    const value=converter.convert(d.value);
    if (value===null) { unresolved.add(d.value.slice(0,220)); return; }
    // Mirror the original selector/media/layer context. A mere declaration
    // before color-mix(var(...)) is insufficient: invalid-at-computed-value.
    const ancestors=[];
    for(let p=d.parent;p && p.type!=='root';p=p.parent) ancestors.push(p);
    if (ancestors.some(p=>p.type==='atrule' && p.name==='keyframes')) {
      unresolved.add(d.value.slice(0,220)); return;
    }
    // Insert next to the outermost selector or positive feature gate,
    // leaving other enclosing @layer/@media conditions in place.
    let i=-1;
    ancestors.forEach((p,n)=>{if(p.type==='rule'||isMixGate(p))i=n;});
    if(i<0) { unresolved.add(d.value.slice(0,220)); return; }
    const anchor=ancestors[i];
    let node=d.clone({value});
    for(const p of ancestors.slice(0,i+1)){
      if(isMixGate(p)) continue;
      const copy=p.clone({nodes:[]});
      copy.append(node);node=copy;
    }
    let gate=additions.get(anchor);
    if(!gate){gate=postcss.atRule({name:'supports',params:'not '+guard});additions.set(anchor,gate);}
    gate.append(node);count++;
  });
  for(const [anchor,gate] of additions) anchor.after(gate);
  if(count) root.append(postcss.comment({text:marker}));
  return count;
}
function selfTest() {
  const palette=paletteFromSources(':root{--success:#2f9e5e}',
    ":root[data-accent=green]{--primary:#338a66;--card:rgba(10,20,30,.5)}:root.dark[data-accent=green]{--primary:#69b793}");
  const conv=makeConverter(palette,new Map([['--color-red-500',[255,0,0,1]]]));
  assert.equal(conv.convert('color-mix(in oklab,var(--color-primary) 10%,transparent)'),'var(--legacy-mix-primary-10, var(--color-primary))');
  assert.equal(conv.convert('color-mix(in srgb,transparent 80%,var(--card))'),'var(--legacy-mix-card-20, var(--card))');
  assert.equal(conv.convert('color-mix(in srgb,var(--color-red-500) 25%,transparent)'),'rgba(255,0,0,0.25)');
  assert.equal(conv.convert('color-mix(in srgb,var(--missing) 50%,transparent)'),null);
  assert.equal(conv.convert('color-mix(in srgb,var(--primary, #d47b4a) 24%,transparent)'), 'var(--legacy-mix-primary-24, rgba(212,123,74,0.24))');
  assert.equal(conv.convert('color-mix(in srgb,var(--missing, #d47b4a) 24%,transparent)'), 'rgba(212,123,74,0.24)');
  assert.match(conv.paletteCss(),/rgba\(51,138,102,0.1\)/);
  assert.match(conv.paletteCss(),/rgba\(105,183,147,0.1\)/);
  assert.match(conv.paletteCss(),/rgba\(10,20,30,0.1\)/);
  const root=postcss.parse('@layer utilities{.x{background:var(--primary)}@supports (color:color-mix(in lab,red,red)){@media(hover:hover){.x:hover{background:color-mix(in oklab,var(--primary) 10%,transparent)}}}.y{color:color-mix(in srgb,var(--primary) 80%,transparent)}}');
  assert.equal(patch(root,conv,new Set()),2);
  const out=root.toString();
  assert.match(out,/@supports not \(color: color-mix\(in srgb, red, transparent\)\)/);
  assert.match(out,/\.x:hover\{background:var\(--legacy-mix-primary-10/);
  assert.match(out,/\.y\{color:var\(--legacy-mix-primary-80/);
  console.log('[legacy-css] self-tests passed');
}
function main(){
  selfTest();
  if(process.argv.includes('--self-test')) return;
  const dist=path.join(frontend,'dist','assets');
  const files=fs.readdirSync(dist,{recursive:true}).filter(f=>f.endsWith('.css')&&fs.statSync(path.join(dist,f)).isFile());
  if(!files.length) throw new Error('[legacy-css] no client CSS found');
  const roots=files.map(f=>({f,root:postcss.parse(fs.readFileSync(path.join(dist,f),'utf8'))}));
  if(roots.some(({root})=>root.toString().includes(marker))) throw new Error('[legacy-css] expected a fresh Vite build');
  const source=name=>fs.readFileSync(path.join(frontend,'src','assets','styles',name),'utf8');
  const palette=paletteFromSources(source('tokens.css'),source('legacy-webkit.css'));
  const staticColors=new Map(), conflicts=new Set();
  for(const {root} of roots) root.walkDecls(/^--color-/,d=>{
    const c=parseColor(d.value);
    if(!c) return;
    if(staticColors.has(d.prop)&&JSON.stringify(staticColors.get(d.prop))!==JSON.stringify(c)) conflicts.add(d.prop);
    else staticColors.set(d.prop,c);
  });
  for(const name of conflicts) staticColors.delete(name);
  const conv=makeConverter(palette,staticColors), unresolved=new Set();
  const host=roots.find(({root})=>root.toString().includes('--primary-soft')&&root.toString().includes('--seed-accent'));
  if(!host) throw new Error('[legacy-css] client theme stylesheet not found');
  let total=0;
  for(const item of roots){
    const n=patch(item.root,conv,unresolved); total+=n;
    console.log('[legacy-css] '+item.f+': '+n+' compatible color declarations');
  }
  if(!total) throw new Error('[legacy-css] no compatible color mixes found; inspect build output');
  host.root.append(postcss.parse(conv.paletteCss()));
  for(const {f,root} of roots) fs.writeFileSync(path.join(dist,f),root.toString());
  console.log('[legacy-css] '+total+' declarations, '+conv.needed.size+' palette variables, '+unresolved.size+' unhandled mixes');
  for(const value of [...unresolved].slice(0,20)) console.warn('[legacy-css] unhandled: '+value);
}
if(require.main===module) main();
module.exports={parseColor,paletteFromSources,makeConverter,patch,selfTest};
