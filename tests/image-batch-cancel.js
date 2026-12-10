'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,serve,send,html,test,until} = require('./lib/harness');
const {check,checkAllHistory,click,panel} = require('./lib/bili-batch');
const {png} = require('./lib/images');

test('图片批次的整批取消',async t => {
    const data = png(300,180);
    const requested = [], closed = new Set(), held = new Set();
    const site = await serve((req,res,url) => {
        if (url.pathname === '/gallery') return html(res,'<title>Batch test</title>');
        if (!url.pathname.endsWith('.png')) return;
        const name = url.pathname.slice(1);
        requested.push(name);
        if (name === 'current-0.png' || name === 'keep-0.png') send(req,res,data,'image/png');
        else {
            held.add(res);
            res.on('close',() => {closed.add(name);held.delete(res);});
            res.writeHead(200,{'Content-Type':'image/png','Content-Length':data.length});
            res.write(data.subarray(0,8)); // Hold the response body until the real download aborts it.
        }
        return true;
    });
    t.defer(site.close);
    t.defer(() => { for (const response of held) response.destroy(); });
    const b = await launch({offline:true}); t.defer(b.close);
    await b.open(site.origin+'/gallery');
    const tabId = await b.tabId('/gallery');
    let p = await panel(b,tabId);
    const start = (name,count) => {
        const items = Array.from({length:count},(_,i) => {
            const key = name+'-'+i+'.png';
            return {key,title:key,file:{kind:'image',ext:'png',url:site.origin+'/'+key}};
        });
        return p.eval('mediaCommand("imageBatchStart",{request:'+JSON.stringify({tabId,imageBatch:name,batchTitle:name,items})+'})');
    };
    const state = id => p.eval('chrome.runtime.sendMessage({downloadHistory:"list"}).then(groups=>groups.find(g=>g.id==='+JSON.stringify(id)+'))');
    const cancel = async id => {
        const card = '#downloads-active [data-id="'+id+'"]';
        const button = 'document.querySelector('+JSON.stringify(card+' [data-action=cancel-batch]')+')';
        await check(p,button+'?.getClientRects().length===1');
        assert.equal(await p.eval('document.querySelector('+JSON.stringify(card+' details')+').open'),false);
        const xy = await p.eval('(()=>{const b='+button+';b.scrollIntoView({block:"nearest"});const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()');
        await p.click(...xy);
        await checkAllHistory(p,'!!document.querySelector('+JSON.stringify('#downloads-history [data-id="'+id+'"][data-state=cancelled]')+')');
    };
    await start('current',8);
    assert.ok(await until(()=>held.size===2 && b.files().length===1),'one image saved and two image responses in progress');
    await start('queued',4);
    await start('keep',1);
    await click(p,'downloads-toggle');
    await cancel('queued');
    assert.deepEqual((await state('queued')).rows.map(row=>row.state),Array(4).fill('cancelled'));
    assert.equal((await state('current')).state,'running');
    assert.equal(held.size,2);
    t.check('未展开的排队批次可整批取消，其余批次的在途请求继续',true);

    await cancel('current');
    assert.ok(await until(()=>closed.size===2 && b.files().includes('keep-0.png')),'both connections aborted; an unrelated queued image saved');
    assert.deepEqual(requested.sort(),['current-0.png','current-1.png','current-2.png','keep-0.png']);
    assert.deepEqual(b.files().sort(),['current-0.png','keep-0.png']);
    assert.deepEqual(fs.readFileSync(path.join(b.downloads,'current-0.png')),data);
    await p.close();
    p = await panel(b,tabId);
    const current = await state('current');
    assert.equal(current.state,'cancelled');
    assert.deepEqual(current.rows.map(row=>row.state),['done',...Array(7).fill('cancelled')]);
    assert.equal((await state('keep')).state,'done');
    await click(p,'downloads-toggle');
    const saved = '#downloads-history [data-id="current"]';
    await checkAllHistory(p,'!!document.querySelector('+JSON.stringify(saved+' summary')+')');
    await p.eval('document.querySelector('+JSON.stringify(saved+' summary')+').click()');
    await check(p,'!!document.querySelector('+JSON.stringify(saved+' [data-action=clear]')+')');
    assert.deepEqual(p.errors,[]);
    t.check('整批取消会中止正在读取的响应、阻止余项发起请求；已保存图片和取消结果重开仍可见、可清理',true);
});
