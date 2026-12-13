'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { chromium } = require(process.env.SI_TEST_PLAYWRIGHT);
const run = process.env.SI_ACCEPTANCE_RUN;
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
const read = name => { try { return fs.readFileSync(path.join(run,name),'utf8'); } catch { return ''; } };
const parse = name => { try { return JSON.parse(read(name)); } catch { return undefined; } };
const save = (name,value) => fs.writeFileSync(path.join(run,name),JSON.stringify(value,null,2));
async function until(desc,f,ms=12000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    const failure=parse('semantic.json');
    if(failure?.ok===false) throw Error('Semantic half failed: '+failure.error);
    const value=await f();
    if(value)return value;
    await wait(100);
  }
  throw Error('Timed out: '+desc);
}
let member,phase='startup',browser;
async function runDriver(){
 try {
  const endpoint=await until('isolated Code loopback DevTools endpoint',()=>{
    const text=read('stderr.log')+read('stdout.log');
    const url=text.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1];
    if (url) return url;
    const port=read('profile/DevToolsActivePort').split(/\r?\n/)[0];
    return /^\d{2,5}$/.test(port) ? 'http://127.0.0.1:'+port : undefined;
  },45000);
  browser=await chromium.connectOverCDP(endpoint,{timeout:10000});
  async function frame(){
    let metadata=[];
    try { return await until('installed plugin Webview frame',async()=>{
      metadata=[];
      for(const env of browser.contexts()) for(const page of env.pages()) {
        metadata.push({url:page.url(),frames:page.frames().map(f=>f.url())});
        for(const f of page.frames()) {
          try{if(await f.locator('#context-title').count()===1 && await f.locator('#relation-title').count()===1)return {page,f};}catch{}
        }
      }
    },18000); } catch(error) {
      save('frame-diagnostic.json',metadata);
      for(const env of browser.contexts()) for(const page of env.pages()){
        try {
          const panelText=await page.locator('.part.panel').innerText({timeout:2000});
          fs.writeFileSync(path.join(run,'panel-diagnostic.txt'),panelText);
          await page.screenshot({path:path.join(run,'workbench-diagnostic.png'),timeout:5000});
        }catch{}
      }
      throw error;
    }
  }
  const checks=[];
  while(true){
    const next=await until('next semantic fixture',()=>{const p=parse('phase.json');return p?.name && p.name!==phase?p:undefined;},65000);
    phase=next.name;
    if(phase==='done'){save('ui.json',{ok:true,checks});return;}
    const {f,page}=await frame();
    const context=f.locator('#context'), relation=f.locator('#relation');
    if(phase==='member'){
      const csp=await f.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
      assert(csp && /default-src 'none'/.test(csp));
      await f.locator('#refresh').click();
      await until('rendered C member highlight and reference groups',async()=>{
        const hits=await context.locator('mark.identifier').allTextContents();
        return hits.includes('level') && (await relation.innerText()).includes('measure') && (await relation.innerText()).includes('publish');
      });
      const left=await f.locator('#context-title').boundingBox();
      const right=await f.locator('#relation-title').boundingBox();
      const panes=await f.locator('.pane').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().width));
      const height=await page.evaluate(()=>innerHeight);
      assert(left && right && left.x<right.x && Math.abs(left.y-right.y)<10 && left.y>height*0.4);
      const ratio=panes[0]/(panes[0]+panes[1]);
      assert(ratio>0.51 && ratio<0.57);
      const source=await context.innerText();
      const beforeText=await relation.locator('.symbol').innerText();
      const refs=relation.locator('.reference-child');
      assert(await refs.count()>=3);
      await f.locator('#graph').click();
      await relation.locator('svg.graph').waitFor();
      assert.match(await relation.locator('.graph-root .title').first().textContent(),/level/);
      assert((await relation.locator('path.reference-edge').count())>0);
      const graphLabels=await relation.locator('.graph-node .title').allTextContents();
      assert.deepEqual(graphLabels.filter(s=>s.startsWith('measure')), ['measure · 2 处']);
      assert(!(await relation.locator('.graph-node .sub').allTextContents()).some(s=>/调用/.test(s)));
      const svg=await relation.locator('svg.graph').boundingBox();
      const rightPane=await relation.boundingBox();
      assert(svg && rightPane && svg.x+svg.width<=rightPane.x+rightPane.width+1, 'Graph peers must fit the actual right pane');
      assert.equal(await context.innerText(),source);
      assert.equal(await relation.locator('.symbol').innerText(),beforeText);
      await page.screenshot({path:path.join(run,'member-graph.png'),timeout:5000});
      await f.locator('#list').click();
      await refs.first().waitFor();
      assert.equal(await relation.locator('.symbol').innerText(),beforeText);
      assert.equal(await context.innerText(),source);
      await page.screenshot({path:path.join(run,'member-list.png'),timeout:5000});
      await context.locator('button.jump').first().click();
      member={left:right.x>left.x,ratio,height,panelHeadingY:left.y};
      const result={ok:true, name:phase, geometry:member, validation:'Actual bottom columns, exact C identifier highlight, true grouped refs without fake call labels, fitted graph and list preserve left content, click source jump'};
      checks.push(result);save(phase+'.ack.json',result);
    }else if(phase==='same-name'){
      await until('actual right editor and relations after same-name switch',async()=>{
        const ct=await context.innerText(),rt=await relation.innerText();
        return ct.includes('same_b.c') && ct.includes('return -222') &&
          !ct.includes('same_a.c') && !ct.includes('return 111') &&
          rt.includes('task_b')&&!rt.includes('task_a');
      });
      const result={ok:true,name:phase,validation:'Rapid A→B with same static name shows B source and B caller only'};
      checks.push(result);save(phase+'.ack.json',result);
    }else if(phase==='type'){
      await f.locator('#refresh').click();
      await until('type shows actual base and derived list',async()=>{
        const t=await relation.innerText();return t.includes('Device')&&t.includes('AdvancedSensor');
      });
      await f.locator('#graph').click();
      await relation.locator('svg.graph').waitFor();
      const labels=await relation.locator('.graph-node .title').allTextContents();
      assert(labels.includes('Device')&&labels.includes('AdvancedSensor'));
      const result={ok:true,name:phase,validation:'Actual C++ base and derived nodes in list and graph'};
      checks.push(result);save(phase+'.ack.json',result);
    }else{throw Error('Unsupported phase: '+phase);}
  }
 } catch(error) {
   const result={ok:false,name:phase,error:String(error.stack||error)};
   save('ui.json',result);
   if(phase!=='startup')save(phase+'.ack.json',result);
   throw error;
 }
}
runDriver().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
