'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {launch,serve,send,html,fixture,test,until} = require('./lib/harness');
const {panel,call,check} = require('./lib/bili-batch');

test('截取与全片任务隔离、取消、重试和保存目录',async t => {
    const movie = fixture('youtube-picture.m4s'), held = new Map();
    let failing = true;
    const site = await serve((req,res,url) => {
        if (url.pathname === '/page') return html(res,'<video preload="auto" src="/film.mp4" controls></video>');
        if (url.pathname === '/first' || url.pathname === '/second' || url.pathname === '/stop') {
            held.set(url.pathname,()=>send(req,res,movie,'video/mp4'));
            return true;
        }
        if (url.pathname === '/retry' && failing) { res.writeHead(403); res.end(); return true; }
        if (url.pathname === '/sound') { send(req,res,fixture('youtube-sound.m4s'),'audio/mp4'); return true; }
        if (['/film.mp4','/retry'].includes(url.pathname)) { send(req,res,movie,'video/mp4'); return true; }
    });
    t.defer(site.close);
    const b = await launch({offline:true}); t.defer(b.close);
    await b.open(site.origin+'/page');
    const tabId = await b.tabId('/page'), p = await panel(b,tabId);
    const key = await until(()=>p.eval('choice(groups.find(g=>g.kind==="video" && !g.playerOnly) || {tracks:[]})?.key'));
    assert.ok(key);
    const size = () => p.eval('document.querySelector("#cards .file-size")?.title');
    const original = await until(size);
    const ticket = await p.eval('(async()=>SnagFolders.issueTicket(await (await navigator.storage.getDirectory()).getDirectoryHandle("Test clips",{create:true})))()');
    function request(file,clip,destination) {
        return {key,mode:'full',title:'Sample',tabId,windowId:1,files:[{kind:'video',url:site.origin+file,ext:'mp4'}],
            duration:12,clip,destination:destination || {path:''}};
    }
    const start = req => call(p,request=>mediaCommand('start',{request}),req);
    const cancel = job => call(p,id=>mediaCommand('cancel',{id}),job.id);
    const getJob = job => call(p,async id=>(await mediaCommand('list')).find(j=>j.id===id),job.id);
    const terminal = async (job,state) => {
        const item = await until(async()=>{const j=await getJob(job); return j && ['done','failed'].includes(j.state) && j;},30000);
        assert.equal(item?.state,state,JSON.stringify(item || job));
        return item;
    };
    const dirs = () => p.eval('(async()=>{const root=await (await navigator.storage.getDirectory()).getDirectoryHandle("snag-media-v1");return Array.fromAsync(root.keys())})()');
    const a = request('/first',{start:2,end:4});
    const first = await start(a);
    assert.equal((await start(a)).id,first.id);
    const second = await start(request('/second',{start:5,end:null},{ticket,path:'Parts'}));
    assert.notEqual(second.id,first.id);
    assert.ok(await until(()=>held.has('/first') && held.has('/second')));
    await check(p,'document.querySelectorAll("#cards .clip-job-state button").length===2 && !document.querySelector("#cards .download").disabled');
    const whole = await start(request('/film.mp4'));
    assert.equal(whole.state,'queued'); assert.notEqual(whole.id,first.id);
    await check(p,'document.querySelector("#cards .download").disabled');
    const queued = await start(request('/stop',{start:6,end:7}));
    await cancel(queued); await cancel(whole);
    held.get('/first')(); held.get('/second')();
    const one = await terminal(first,'done'), two = await terminal(second,'done');
    assert.equal(one.clipStrategy,'full'); assert.ok(fs.existsSync(one.filename));
    assert.match(one.filename,/Sample \[00-02_00-04\]\.mp4$/);
    assert.ok(two.fileId == null);
    const local = await call(p,async()=>{
        const root=await navigator.storage.getDirectory(), chosen=await root.getDirectoryHandle('Test clips');
        const parts=await chosen.getDirectoryHandle('Parts'), file=await parts.getFileHandle('Sample [00-05_end].mp4');
        return (await file.getFile()).size;
    });
    assert.equal(local,two.result.size); assert.ok(local>0 && local<movie.length);
    await check(p,'document.querySelector("#cards .download-state").textContent.trim()===""');
    await check(p,'$id("downloads-toggle").dataset.state==="done"');
    assert.equal(await size(),original);
    assert.deepEqual(await dirs(),[]);
    t.check('相同区间去重、不同区间并发、全片独立排队，取消排队任务后两个目录分别保存且卡片保留原大小',true);

    const stop = await start(request('/stop',{start:1,end:2}));
    assert.ok(await until(()=>held.has('/stop')));
    await cancel(stop);
    assert.deepEqual(await dirs(),[]);
    const retry = await start(request('/retry',{start:1,end:2}));
    const failed = await terminal(retry,'failed');
    assert.equal(failed.canRetry,true);
    const changed = request('/retry',{start:2,end:3});
    assert.equal(await call(p,(id,request)=>chrome.runtime.sendMessage({mediaTarget:'bridge',op:'retry',id,request}).then(r=>r.error),retry.id,changed),'mediaBadFile');
    await check(p,'document.querySelector("#cards .clip-job-state")?.textContent.includes(i18n.retryDownload)');
    failing = false;
    await call(p,id=>mediaCommand('retry',{id}),retry.id);
    const retried=await terminal(retry,'done');
    assert.deepEqual(retried.clip,{start:1,end:2});
    assert.deepEqual(await dirs(),[]);
    t.check('运行中取消释放暂存，失败可重试并沿用原区间',true);

    const history = () => p.eval('chrome.runtime.sendMessage({downloadHistory:"list",refreshFiles:true})');
    const saved = await until(async()=> (await history()).find(j=>j.id===one.id && j.exists===true));
    assert.deepEqual(saved.clip,a.clip);
    const custom = (await history()).find(j=>j.id===two.id);
    assert.equal(custom.destination.folder,'Test clips'); assert.equal(custom.fileId,undefined);
    await call(p,id=>chrome.runtime.sendMessage({downloadHistory:'clear',id}),one.id);
    assert.equal(fs.existsSync(one.filename),true);
    t.check('浏览器成品有可用的文件记录，独立目录记录正确显示位置；移出记录保留磁盘成品',true);

    failing=true;
    const pair=request('/retry',{start:5,end:7});
    pair.files.push({kind:'audio',url:site.origin+'/sound',ext:'m4a'});
    const media=await b.attach((await b.targets()).find(t=>t.url===b.url('media-host.html')).targetId,false);
    for (const expire of [false,true]) {
        const partial=await start(pair), failure=await terminal(partial,'failed');
        assert.ok(failure.bytes>0 && (await dirs()).includes(partial.id));
        if (expire) await call(media,id=>{ jobs.get(id).expires=Date.now()-1; return reap(); },partial.id);
        else {
            assert.ok(await until(async()=>(await history()).some(j=>j.id===partial.id && j.state==='failed')));
            await call(p,id=>chrome.runtime.sendMessage({downloadHistory:'clear',id}),partial.id);
        }
        assert.deepEqual(await dirs(),[]);
    }
    t.check('分轨失败保留可重试的完整音轨，移出历史或到期后清理片段暂存目录',true);
});
