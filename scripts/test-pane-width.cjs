const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const src=fs.readFileSync(__dirname+'/../src/pane-width.ts','utf8');
const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const exportsForTest={};
new Function('exports',js)(exportsForTest);
const {applyDashboardWidth,watchDashboardWidth}=exportsForTest;
function windowMock(){
 const callbacks=new Map,observers=[],listeners=new Set;
 let i=0;
 return {callbacks,observers,listeners,requestAnimationFrame(f){callbacks.set(++i,f);return i;},
  cancelAnimationFrame(id){callbacks.delete(id);},
  addEventListener(_,cb){listeners.add(cb);},removeEventListener(_,cb){listeners.delete(cb);},
  flush(){for(const [id,f] of [...callbacks]){callbacks.delete(id);f();}},
  ResizeObserver:class {constructor(f){this.callback=f;observers.push(this);}observe(p){this.pane=p;}disconnect(){this.pane=null;}}
 };
}
const win=windowMock(),secondary=windowMock();
let pane={clientWidth:1200,clientLeft:2,getBoundingClientRect:()=>({left:20})};
let migrated,inserted;
const el={ownerDocument:{defaultView:win},closest:()=>pane,style:{},getBoundingClientRect:()=>({left:172}),
 onWindowMigrated(f){migrated=f;return()=>{migrated=null;};},onNodeInserted(f){inserted=f;return()=>{inserted=null;};}};
const w=watchDashboardWidth(el,()=>applyDashboardWidth(el,75));
assert.equal(el.style.width,'900px');assert.equal(el.style.marginLeft,'0px');
pane.clientWidth=800;win.observers[0].callback();win.observers[0].callback();assert.equal(win.callbacks.size,1);
win.flush();assert.equal(el.style.width,'600px');
pane.clientWidth=620;win.observers[0].callback();win.flush();
assert.deepEqual(el.style,{width:'',maxWidth:'',marginLeft:'',marginRight:''});
pane.clientWidth=1600;for(const cb of win.listeners)cb();win.flush();assert.equal(el.style.width,'1200px');
const old=pane;pane={clientWidth:1600,getBoundingClientRect:()=>({left:12})};inserted();win.flush();assert.equal(win.observers[0].pane,null);
assert.equal(win.observers.at(-1).pane,pane);assert.notEqual(pane,old);
el.ownerDocument={defaultView:secondary};migrated();secondary.flush();assert.equal(win.listeners.size,0);
assert.equal(secondary.observers.at(-1).pane,pane);
pane=null;w.queue();secondary.flush();assert.equal(el.style.width,'');assert.equal(el.style.maxWidth,'');
pane={clientWidth:1000,getBoundingClientRect:()=>({left:20})};inserted();secondary.flush();assert.equal(el.style.width,'750px');
w.queue();w.dispose();assert.equal(secondary.callbacks.size,0);assert.equal(secondary.listeners.size,0);assert.equal(secondary.observers.at(-1).pane,null);
assert.equal(inserted,null);assert.equal(migrated,null);
console.log('Width regression passed: resize, narrow recovery, reinsertion, window migration, and cleanup.');
