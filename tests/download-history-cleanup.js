'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {launch,serve,send,html,fixture,intercept,test,until} = require('./lib/harness');
const {call,click,check,checkAllHistory,host,panel,json} = require('./lib/bili-batch');

test('下载面板释放后台任务、临时音轨与分集标记',async t => {
    const b = await launch({offline:true}); t.defer(b.close);
    const movie = fixture('video.mp4'), audio = fixture('preview-audio.m4s');
    const held = new Map();
    const site = await serve((req,res,u) => {
        if (u.pathname === '/watch') return html(res,'<video src="/clip.mp4" controls muted preload="auto"></video>');
        if (u.pathname === '/clip.mp4') { send(req,res,movie,'video/mp4'); return true; }
        if (u.pathname === '/sound') { send(req,res,audio,'audio/mp4'); return true; }
        if (u.pathname === '/broken') { res.writeHead(503); res.end(); return true; }
        if (u.pathname.startsWith('/hold-')) {
            held.set(u.pathname,() => send(req,res,movie,'video/mp4'));
            return true;
        }
    });
    t.defer(site.close);
    t.defer(() => { for (const finish of held.values()) finish(); });
    const video = {bvid:'BV1Cleanup',aid:601,title:'多 P 回收样片',cid:601,
        pages:[1,2,3].map(i=>({page:i,part:'Part '+i,cid:600+i,duration:4}))};
    const h = await host(b,u => {
        if (u.pathname === '/x/web-interface/nav') return json({code:0,data:{wbi_img:{
            img_url:'https://local.test/7cd084941338484aae1ad9425b84077c.png',sub_url:'https://local.test/4932caff0ff746eab6f01bf08b70ac45.png'}}});
        if (u.pathname === '/x/player/wbi/playurl') {
            const cid = u.searchParams.get('cid');
            if (cid === '602') return json({code:-500});
            return json({code:0,data:{quality:80,durl:[{url:site.origin+(cid==='603' ? '/hold-episode' : '/clip.mp4')}]}});
        }
        return json({code:-404});
    });
    const page = await b.open('about:blank');
    await intercept(page,['https://*/*'],() => ['text/html; charset=utf-8','<!doctype html><title>Parts</title><script>window.__INITIAL_STATE__='+
        JSON.stringify({videoData:video})+'</script>']);
    await page.send('Page.navigate',{url:'https://www.bilibili.com/video/'+video.bvid});
    const source = await panel(b,await b.tabId('/video/'+video.bvid));
    await b.open(site.origin+'/watch');
    const tab = await b.tabId('/watch');
    let manager = await panel(b,tab);
    const mediaKey = 'choice(groups.find(g=>g.kind==="video" && g.tracks.some(t=>t.record.url.endsWith("/clip.mp4")))).key';
    await check(manager,'!!('+mediaKey+')');
    const key = await manager.eval(mediaKey);
    const episode = part => '#bili-rows .episode-row[data-key="'+video.bvid+'/p'+part+'"]';
    const marked = '[...document.querySelectorAll('+JSON.stringify(episode(1)+' .work-badge')+')].some(el=>el.textContent===i18n.downloaded)';
    async function openEpisodes() {
        if (await source.eval('$id("bili-workbench").hidden')) await click(source,'bili-entry');
        await check(source,'!!document.querySelector('+JSON.stringify(episode(1))+')');
    }
    async function startEpisode(part) {
        await openEpisodes(); await click(source,'bili-clear');
        await source.eval('document.querySelector('+JSON.stringify(episode(part))+').click()');
        await click(source,'bili-start');
        await check(source,'$id("bili-workbench").hidden');
    }
    async function openHistory() {
        if (await manager.eval('$id("downloads-panel").hidden')) await click(manager,'downloads-toggle');
        await check(manager,'!$id("downloads-panel").hidden');
    }
    const entry = id => 'document.querySelector('+JSON.stringify('.download-entry[data-id="'+id+'"]')+')';
    async function rowAction(id,name) {
        const el = entry(id);
        if (name==='clear') await checkAllHistory(manager,'!!'+el);
        else await check(manager,'!!'+el);
        if (await manager.eval(el+'.matches("details:not([open])")')) await manager.eval(el+'.querySelector("summary").click()');
        if (name === 'clear' && await manager.eval(el+'.matches("article")'))
            await manager.eval(el+'.querySelector("[data-action=more]").click()');
        const button = el+'.querySelector('+JSON.stringify('[data-action="'+name+'"]')+')';
        await check(manager,'!!'+button);
        await manager.eval(button+'.click()');
    }
    const command = (op,args) => call(manager,(op,args)=>mediaCommand(op,args),op,args);
    const start = (key,files) => command('start',{request:{key,title:key,mode:'full',tabId:tab,files}});
    const file = path => ({url:site.origin+path,ext:'mp4'});
    const history = () => manager.eval('chrome.runtime.sendMessage({downloadHistory:"list"})');
    async function batchWith(rowState) {
        const result = await until(async()=>(await history()).find(job=>job.kind==='bili' && job.rows.some(r=>r.state===rowState)));
        assert.ok(result,'episode reached '+rowState+' in download history');
        return result;
    }
    async function journalKeys() {
        return b.sw.eval('new Promise((resolve,reject)=>{const open=indexedDB.open("snag-download-history");open.onerror=()=>reject(open.error);'+
            'open.onsuccess=()=>{const db=open.result,read=db.transaction("entries").objectStore("entries").getAllKeys();'+
            'read.onsuccess=()=>{db.close();resolve(read.result)};read.onerror=()=>{db.close();reject(read.error)}}})');
    }
    const cache = () => h.eval('Array.fromAsync(root.keys())');
    const failedCard = '!!document.querySelector("#cards .download-state[data-state=failed]")';
    async function verifyReleased(ids) {
        assert.ok((await command('list')).every(job=>!ids.includes(job.id)),'host released the cleared jobs');
        assert.ok((await cache()).every(name=>!ids.includes(name)),'cleared job directories removed immediately');
        assert.ok((await journalKeys()).every(id=>!ids.includes(id)),'journal contains no tombstones for cleared tasks');
    }
    function holdSnapshot() {
        const send = chrome.runtime.sendMessage;
        let snapshot;
        chrome.runtime.sendMessage = function(message,...args) {
            if (message.mediaTarget !== 'sidebar') return send.call(chrome.runtime,message,...args);
            snapshot = message;
            return Promise.resolve();
        };
        try { notify(true); return snapshot; }
        finally { chrome.runtime.sendMessage = send; }
    }
    await openHistory();

    for (const clearAll of [false,true]) {
        await startEpisode(1);
        const completedBatch = await batchWith('done');
        const [saved] = await b.sw.eval('chrome.downloads.search({id:'+completedBatch.rows[0].fileId+'})');
        await startEpisode(2);
        const failedBatch = await batchWith('failed');
        await startEpisode(3);
        assert.ok(await until(()=>held.has('/hold-episode')));
        const runningBatch = await batchWith('active');
        await rowAction(runningBatch.id,'cancel');
        const cancelledBatch = await batchWith('removed');
        assert.equal(cancelledBatch.id,runningBatch.id);
        held.delete('/hold-episode');
        await openEpisodes(); await check(source,marked);

        const failed = await start(key,[file('/broken'),{url:site.origin+'/sound',ext:'m4a'}]);
        await check(manager,failedCard);
        const retained = await call(h,async id => {
            const dir = await root.getDirectoryHandle(id);
            const sizes = [];
            for await (const handle of dir.values()) if (handle.kind==='file') sizes.push((await handle.getFile()).size);
            return sizes;
        },failed.id);
        assert.ok(retained.includes(audio.length),'retryable failure retained the complete audio track');

        const cancelled = await start('cancel-'+clearAll,[file('/hold-cancel-'+clearAll)]);
        assert.ok(await until(()=>held.has('/hold-cancel-'+clearAll)));
        await rowAction(cancelled.id,'cancel');
        await check(manager,entry(cancelled.id)+'?.dataset.state==="cancelled"');
        held.delete('/hold-cancel-'+clearAll);
        const ids = [completedBatch.id,failedBatch.id,cancelledBatch.id,failed.id,cancelled.id];
        const before = await journalKeys();
        assert.ok(ids.every(id=>before.includes(id)),'all terminal records are persisted before clearing');
        const delayed = await call(h,holdSnapshot);
        let active, activeBatch;
        if (clearAll) {
            active = await start('unfinished',[file('/hold-active')]);
            assert.ok(await until(()=>held.has('/hold-active')));
            await startEpisode(3);
            assert.ok(await until(()=>held.has('/hold-episode')));
            activeBatch = await batchWith('active');
            await openEpisodes(); await check(source,marked);
            await manager.eval('window.confirm=()=>true');
            await click(manager,'downloads-clear');
            await check(manager,'!document.querySelector("#downloads-history .download-entry")');
            await verifyReleased(ids);
        } else {
            for (const id of ids) {
                await rowAction(id,'clear');
                await check(manager,'!'+entry(id));
                await verifyReleased([id]);
            }
        }
        await check(source,'!('+marked+') && !!document.querySelector('+JSON.stringify(episode(1))+')');
        await check(manager,'!('+failedCard+')');
        assert.deepEqual(fs.readFileSync(saved.filename),movie,'clearing history preserves the saved episode');
        await call(h,message=>chrome.runtime.sendMessage(message),delayed);
        assert.ok(await source.eval('!('+marked+')'),'a delayed host notification does not restore the episode badge');
        await verifyReleased(ids);
        await h.eval('notify(true)');
        await manager.close(); manager = await panel(b,tab); await openHistory();
        assert.ok((await history()).every(job=>!ids.includes(job.id)),'a fresh host snapshot and a reopened panel do not revive cleared tasks');
        if (active) {
            await check(manager,entry(active.id)+'?.dataset.state==="downloading"');
            await check(manager,entry(activeBatch.id)+'?.dataset.state==="running"');
            assert.ok((await cache()).includes(active.id),'active media retained its working directory');
            held.get('/hold-active')(); held.delete('/hold-active');
            held.get('/hold-episode')(); held.delete('/hold-episode');
            await checkAllHistory(manager,entry(active.id)+'?.dataset.state==="done" && '+entry(activeBatch.id)+'?.dataset.state==="done"');
        }
        t.check(clearAll ? '清空历史释放终态记录和 OPFS，开放工作台更新，活动下载继续并成功保存' :
            '逐条清理分集、失败与取消任务，已保存分集保留，跨网页状态与历史数据库同步',true);
    }

    const blocked = await start(key,[file('/broken'),{url:site.origin+'/sound',ext:'m4a'}]);
    await check(manager,entry(blocked.id)+'?.dataset.state==="failed"');
    assert.ok((await cache()).includes(blocked.id));
    const newest = await start('after-locked-directory',[file('/clip.mp4')]);
    await check(manager,entry(newest.id)+'?.dataset.state==="done"');
    const siblings = (await history()).filter(job=>job.id!==blocked.id).map(job=>job.id);
    assert.ok(siblings.includes(newest.id) && siblings.length>1,'the failing record has both older and newer siblings');
    await call(h,id => {
        const remove = root.removeEntry.bind(root);
        root.removeEntry = (name,options) => {
            if (name===id) throw new DOMException('Directory is in use','NoModificationAllowedError');
            return remove(name,options);
        };
    },blocked.id);
    try {
        await manager.eval('window.confirm=()=>true');
        await click(manager,'downloads-clear');
        await check(manager,siblings.map(id=>'!'+entry(id)).join(' && '));
        await verifyReleased(siblings);
        assert.equal((await command('list')).find(job=>job.id===blocked.id)?.canRetry,true,'the host retains the failed task');
        assert.ok((await cache()).includes(blocked.id),'the locked directory is still present');
        assert.ok((await journalKeys()).includes(blocked.id),'the failed removal stays in the journal');
        await check(manager,entry(blocked.id)+'?.dataset.state==="failed" && '+failedCard);
    } finally { await h.eval('delete root.removeEntry'); }
    await rowAction(blocked.id,'clear');
    await check(manager,'!'+entry(blocked.id)+' && !('+failedCard+')');
    await verifyReleased([blocked.id]);
    t.check('单项目录删除失败时保留可重试的任务和历史，其余记录清除，解除占用后再次清理成功',true);
    assert.deepEqual(h.errors,[]); assert.deepEqual(manager.errors,[]); assert.deepEqual(source.errors,[]);
});
