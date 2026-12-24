'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {launch,serve,send,html,fixture,test,until,intercept} = require('./lib/harness');
const {call,click,input,check,checkAllHistory,json,panel} = require('./lib/bili-batch');
const png = require('./lib/images').png(480,320), pdf = Buffer.from('%PDF-1.4\n%%EOF');
const opfsFiles = (session,folder) => call(session,async folder=>{
    let dir = await navigator.storage.getDirectory();
    for (const name of folder.split('/')) dir = await dir.getDirectoryHandle(name);
    const files = {};
    for await (const [name,entry] of dir.entries()) if (entry.kind==='file') {
        const data = await (await entry.getFile()).arrayBuffer();
        files[name] = btoa(Array.from(new Uint8Array(data),byte=>String.fromCharCode(byte)).join(''));
    }
    return files;
},folder);
async function gesture(s,selector) {
    const pos = await call(s,selector=>{
        const e=document.querySelector(selector); e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect();
        return [r.left+r.width/2,r.top+r.height/2];
    },selector);
    await s.click(...pos);
}
test('双模式保存位置、授权、临时覆盖与同名写入',async t => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(),'snag-folder-test-'));
    t.defer(()=>{ if (path.dirname(profile)===os.tmpdir() && path.basename(profile).startsWith('snag-folder-test-'))
        fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); });
    let b = await launch({offline:true,profile}); t.defer(()=>b.close());
    const site = await serve((req,res,u)=>{
        if (u.pathname==='/page') return html(res,'<img src="/poster.png"><video muted src="/film.mp4" preload="auto" title="Film"></video><audio src="/music.m4a" preload="auto"></audio>');
        const type = {'/film.mp4':'video/mp4','/music.m4a':'audio/mp4','/poster.png':'image/png','/guide.pdf':'application/pdf'}[u.pathname];
        if (type) { send(req,res,{'/film.mp4':fixture('video.mp4'),'/music.m4a':fixture('preview-audio.m4s'),'/poster.png':png,'/guide.pdf':pdf}[u.pathname],type); return true; }
    });
    t.defer(site.close);
    let settings = await b.open(b.url('options.html'));
    await check(settings,'document.querySelector("#folder-browser").checked && !!window.showDirectoryPicker');
    await check(settings,'document.querySelector("#folder-current").textContent===i18n.folderBrowser && !document.querySelector("#folder-open").hidden');
    await settings.eval('chrome.downloads.showDefaultFolder=()=>{window.openedDownloads=navigator.userActivation.isActive}');
    await gesture(settings,'#folder-open');
    assert.equal(await settings.eval('window.openedDownloads'),true);
    await gesture(settings,'#folder-change summary');
    await input(settings,'folder-path','../Snag/..\\B:站. /CON','change');
    await check(settings,'SnagFolders.settings().then(c=>c.relative==="Snag/B_站/_CON")');
    await settings.send('Page.reload'); await check(settings,'document.querySelector("#folder-path").value==="Snag/B_站/_CON"');
    await check(settings,'document.querySelector("#folder-current").textContent===i18n.folderBrowser+" / Snag / B_站 / _CON"');
    let page, p, visit = 0;
    async function openResources() {
        const route='/page?visit='+(++visit);
        page = await b.open(site.origin+route);
        // The restarted profile may restore the previous tab and reuse its cached files.
        // Exercise saving with four completed requests belonging to this particular tab.
        await call(page,paths=>Promise.all(paths.map(async url=>{
            const response=await fetch(url,{cache:'no-store'});
            return (await response.arrayBuffer()).byteLength;
        })),['/film.mp4','/poster.png','/guide.pdf','/music.m4a']);
        p = await panel(b,await b.tabId(route));
        await p.eval('selectFilter("all")');
        await check(p,'["film.mp4","poster.png","guide.pdf","music.m4a"].every(name=>groups.some(g=>g.tracks.some(t=>t.record.url.endsWith(name))))');
    }
    async function save(name) {
        const expr = 'Array.from(rows.values()).find(r=>r.group.tracks.some(t=>t.record.url.endsWith('+JSON.stringify(name)+')))';
        await check(p,'!!'+expr+' && !'+expr+'.node.querySelector(".download").disabled');
        await p.eval(expr+'.node.querySelector(".download").click()');
    }
    await openResources();
    const relative = path.join(b.downloads,'Snag','B_站','_CON');
    await save('guide.pdf'); await save('film.mp4');
    assert.ok(await until(()=>fs.readdirSync(relative).some(n=>n.endsWith('.mp4')) && fs.existsSync(path.join(relative,'guide.pdf'))));
    assert.deepEqual(fs.readFileSync(path.join(relative,'guide.pdf')),pdf);
    const savedVideo = fs.readdirSync(relative).find(n=>n.endsWith('.mp4'));
    assert.deepEqual(fs.readFileSync(path.join(relative,savedVideo)),fixture('video.mp4'));
    t.check('默认模式及相对子目录净化并持久保存，侧栏直存 PDF 与离屏视频均落入同一目录',true);

    // Headless Chromium has no interactive OS picker. Its return value here is a native disk-backed
    // DirectoryHandle. Structured cloning, writes, locks, transactions and FFmpeg all run unmodified.
    await settings.eval('window.showDirectoryPicker=async opts=>{window.pickerOptions=opts;return (await navigator.storage.getDirectory()).getDirectoryHandle("Local target",{create:true})}');
    await gesture(settings,'#folder-change summary'); await gesture(settings,'#folder-pick');
    await check(settings,'document.querySelector("#folder-local").checked && document.querySelector("#folder-open").hidden && document.querySelector("#folder-current").textContent==="Local target"');
    assert.equal(await settings.eval('pickerOptions.mode'),'readwrite');
    await settings.eval('window.showDirectoryPicker=async()=>{throw new DOMException("cancelled","AbortError")}');
    await click(settings,'folder-pick'); await check(settings,'SnagFolders.settings().then(c=>c.handle?.name==="Local target")');
    await settings.eval('window.showDirectoryPicker=async()=>{throw new DOMException("restricted","SecurityError")}');
    await click(settings,'folder-pick'); await check(settings,'document.querySelector("#folder-status").textContent===i18n.folderPickError');
    await settings.eval('(async()=>{const h=(await SnagFolders.settings()).handle;const f=await h.getFileHandle("keep.crswap",{create:true});const w=await f.createWritable();await w.write("existing file");await w.close()})()');
    await settings.eval('(async()=>{const h=(await SnagFolders.settings()).handle;const disk={stream:()=>new ReadableStream({pull(c){'+
        'if(window.holdingWrite)return new Promise(()=>{});window.holdingWrite=true;c.enqueue(new Uint8Array(64))}})};'+
        'SnagFolders.write(h,"","interrupted.pdf",disk,new AbortController().signal);return true})()');
    await check(settings,'window.holdingWrite');
    await b.kill(); b = await launch({offline:true,profile});
    settings = await b.open(b.url('options.html'));
    await check(settings,'document.querySelector("#folder-local").checked && document.querySelector("#folder-status").textContent.includes("Local target")');
    await settings.eval('window.allow=false;FileSystemHandle.prototype.queryPermission=async()=>allow?"granted":"prompt";FileSystemHandle.prototype.requestPermission=async()=>{window.allow=true;return "granted"}');
    await settings.eval('new BroadcastChannel("snag-folder-settings").postMessage(true)');
    await check(settings,'!document.querySelector("#folder-authorize").hidden'); await gesture(settings,'#folder-authorize');
    await check(settings,'document.querySelector("#folder-authorize").hidden');
    await openResources();
    for (const name of ['poster.png','guide.pdf','film.mp4','music.m4a']) await save(name);
    const savedAll = await until(async()=>{const names=Object.keys(await opfsFiles(p,'Local target'));return names.length===5 && names.some(n=>n.endsWith('.m4a'))});
    if (!savedAll) assert.fail('Unexpected contents after restart: '+JSON.stringify(await p.eval('(async()=>{const out=[];for await(const [name,h] of (await SnagFolders.settings()).handle.entries()){const f=await h.getFile();out.push([name,f.size,f.lastModified])}return {out,jobs:mediaJobs.map(j=>[j.title,j.state,j.error])}})()')));
    const files = await opfsFiles(p,'Local target');
    assert.ok(!Object.hasOwn(files,'interrupted.pdf'));
    assert.ok(!Object.hasOwn(files,'interrupted.pdf.crswap')); assert.equal(Buffer.from(files['keep.crswap'],'base64').toString(),'existing file');
    for (const [ext,bytes] of [['.png',png],['.pdf',pdf],['.mp4',fixture('video.mp4')],['.m4a',fixture('preview-audio.m4s')]]) {
        const name = Object.keys(files).find(k=>k.endsWith(ext)); assert.ok(name,ext); assert.deepEqual(Buffer.from(files[name],'base64'),bytes);
    }
    await save('guide.pdf'); await check(p,'mediaJobs.filter(j=>j.state==="done" && j.title.endsWith(".pdf")).length===2');
    assert.equal((await opfsFiles(p,'Local target'))['guide (1).pdf'],pdf.toString('base64'));
    const collisions = await p.eval('(async()=>{const h=(await SnagFolders.settings()).handle,s=new AbortController().signal;return Promise.all([1,2].map(n=>SnagFolders.write(h,"","guide.pdf",new Blob([String(n)]),s)))})()');
    assert.deepEqual(collisions.sort(),['guide (2).pdf','guide (3).pdf']);
    assert.equal((await opfsFiles(p,'Local target'))['guide.pdf'],pdf.toString('base64'));
    await p.eval('(async()=>{const h=(await SnagFolders.settings()).handle;let n=0;const source={stream:()=>new ReadableStream({pull(c){if(++n===1)c.enqueue(new Uint8Array(64));else c.error(Error("interrupted"))}})};try{await SnagFolders.write(h,"","partial.bin",source,new AbortController().signal)}catch(e){return e.message}})()');
    assert.ok(!Object.hasOwn(await opfsFiles(p,'Local target'),'partial.bin'));
    t.check('真实重启后 IndexedDB 句柄可用，取消、敏感目录提示与重新授权；四类单文件字节、并发同名去重及失败写入清理',true);

    const target = (await b.targets()).find(v=>v.url===b.url('media-host.html'));
    const h = await b.attach(target.targetId);
    // Expire only the destination write. Input tracks, the job and the retry button stay real.
    await h.eval('const nativeFile=FileSystemDirectoryHandle.prototype.getFileHandle;'+
        'FileSystemDirectoryHandle.prototype.getFileHandle=function(name,opts){if(localStorage.getItem("testExpiredWrite")==="yes" && this.name==="Local target" && name.endsWith(".mp4"))'+
        'return Promise.reject(new DOMException("Permission expired","NotAllowedError"));return nativeFile.call(this,name,opts)}');
    const unrelated = await b.open(site.origin+'/retry-panel');
    const other = await panel(b,await b.tabId('/retry-panel'));
    await other.eval('window.grantLog=[];window.folderAnswer="granted";FileSystemHandle.prototype.queryPermission=async()=>"prompt";'+
        'FileSystemHandle.prototype.requestPermission=async function(){grantLog.push([this.name,navigator.userActivation.isActive]);'+
        'if(folderAnswer==="granted") localStorage.removeItem("testExpiredWrite");return folderAnswer}');
    async function failLocalSave() {
        await h.eval('localStorage.setItem("testExpiredWrite","yes")'); await save('film.mp4');
        const id = await until(()=>other.eval('mediaJobs.find(j=>j.state==="failed" && j.error==="mediaFolderAccess")?.id'));
        assert.ok(id);
        if (await other.eval('$id("downloads-panel").hidden')) await gesture(other,'#downloads-toggle');
        const entry = '#downloads-history .download-entry[data-id="'+id+'"]';
        await check(other,'!!document.querySelector('+JSON.stringify(entry)+')');
        const selector = entry+' [data-action="retry"]';
        await check(other,'document.querySelector('+JSON.stringify(selector)+')?.textContent===i18n.retryDownload');
        return {id,selector};
    }
    const savedBefore = await opfsFiles(p,'Local target');
    const grantJob = await failLocalSave();
    await settings.eval('(async()=>{window.beforeRetryFolder=await SnagFolders.settings();const root=await navigator.storage.getDirectory();'+
        'await SnagFolders.configure({mode:"local",handle:await root.getDirectoryHandle("New default",{create:true}),relative:""})})()');
    const reads = () => site.log.filter(r=>r.path==='/film.mp4' && r.method==='GET').length;
    const beforeGrant = reads();
    await gesture(other,grantJob.selector);
    await check(other,'mediaJobs.find(j=>j.id==="'+grantJob.id+'")?.state==="done"');
    const savedAfter = await opfsFiles(p,'Local target');
    const added = Object.keys(savedAfter).filter(name=>!Object.hasOwn(savedBefore,name));
    assert.equal(added.length,1); assert.deepEqual(Buffer.from(savedAfter[added[0]],'base64'),fixture('video.mp4'));
    assert.deepEqual(await other.eval('grantLog'),[['Local target',true]]);
    assert.deepEqual(await opfsFiles(p,'New default'),{});
    await settings.eval('SnagFolders.configure(beforeRetryFolder)');
    assert.equal(reads(),beforeGrant);
    const fallbackJob = await failLocalSave(), beforeFallback = reads();
    await other.eval('window.folderAnswer="denied"');
    for (const cancel of ['button','Escape']) {
        await gesture(other,fallbackJob.selector);
        await check(other,'$id("folder-fallback").open');
        if (cancel === 'button') await gesture(other,'#folder-fallback button[value="cancel"]');
        else for (const type of ['rawKeyDown','keyUp'])
            await other.send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        // Retrying must work on the next click, without waiting for a history refresh.
        const state = await call(other,(id,selector)=>[
            mediaJobs.find(j=>j.id===id).state, $id('folder-fallback').open,
            document.querySelector(selector).hasAttribute('aria-busy')
        ],fallbackJob.id,fallbackJob.selector);
        assert.deepEqual(state,['failed',false,false],cancel+' leaves the failed job ready to retry');
    }
    await gesture(other,fallbackJob.selector); await check(other,'$id("folder-fallback").open');
    await gesture(other,'#folder-fallback button[value="browser"]');
    await check(other,'mediaJobs.find(j=>j.id==="'+fallbackJob.id+'")?.state==="done"');
    const fallbackId = await other.eval('mediaJobs.find(j=>j.id==="'+fallbackJob.id+'").fileId');
    const fallbackFile = await b.sw.eval('chrome.downloads.search({id:'+fallbackId+'}).then(items=>items[0].filename)');
    assert.equal(path.dirname(fallbackFile),b.downloads); assert.deepEqual(fs.readFileSync(fallbackFile),fixture('video.mp4'));
    assert.equal(reads(),beforeFallback); assert.deepEqual(await other.eval('grantLog'),Array.from({length:4},()=>['Local target',true]));
    assert.deepEqual(await opfsFiles(p,'Local target'),savedAfter);
    await h.eval('FileSystemDirectoryHandle.prototype.getFileHandle=nativeFile;localStorage.removeItem("testExpiredWrite")');
    await other.close(); await unrelated.close();
    t.check('换过默认目录后，在其他标签页重试仍授权原目录；取消保留任务，改存浏览器沿用已下载字节',true);

    await b.sw.eval('chrome.storage.sync.set({saveAs:true})'); await check(p,'G.saveAs');
    // Observe saveAs at the browser boundary and accept the single-file dialog in this headless profile.
    await p.eval('window.directOptions=[];const realDownload=chrome.downloads.download.bind(chrome.downloads);chrome.downloads.download=(opts,callback)=>{directOptions.push(opts);return realDownload({...opts,saveAs:false},callback)}');
    await save('poster.png'); await check(p,'directOptions.some(o=>o.saveAs===true)');
    assert.ok(await until(()=>fs.existsSync(path.join(b.downloads,'poster.png'))));
    await p.eval('selectFilter("image");$id("multi").click();$id("select-all").click();$id("save-selected").click()');
    assert.ok(await until(async()=>Object.keys(await opfsFiles(p,'Local target')).some(n=>n.endsWith('(1).png'))));
    assert.equal(await p.eval('directOptions.length'),1);
    t.check('单文件请求另存为，侧栏多选在相同设置下静默保存到自定义目录',true);

    const info = {bvid:'BV1Local',aid:12,title:'Batch title',pages:[{cid:11,page:1,part:'One'},{cid:12,page:2,part:'Two'}]};
    info.ugc_season = {id:77,title:info.title,sections:[{id:3,title:'Collection group',episodes:[
        {aid:33,cid:33,title:'Lead'},{aid:44,cid:44,title:'Second'},
        {aid:info.aid,bvid:info.bvid,cid:11,title:'Shared',pages:info.pages}]}]};
    await intercept(h,['https://*/*'],u=>{
        if (u.pathname.endsWith('/nav')) return json({code:0,data:{wbi_img:{img_url:'https://test.invalid/'+ 'a'.repeat(32)+'.png',sub_url:'https://test.invalid/'+'b'.repeat(32)+'.png'}}});
        return json({code:0,data:{quality:80,durl:[{url:site.origin+'/film.mp4'}]}});
    });
    await h.eval('BiliBatches.cooldown=()=>0');
    await intercept(page,['https://*/*'],()=>['text/html','<!doctype html><script>window.__INITIAL_STATE__='+JSON.stringify({videoData:info})+'</script>']);
    await page.send('Page.navigate',{url:'https://www.bilibili.com/video/BV1Local'});
    await check(p,'!$id("bili-entry").hidden');
    async function chooseAll() {
        await click(p,'bili-entry'); await check(p,'document.querySelectorAll(".episode-row").length===2'); await click(p,'bili-all');
    }
    await chooseAll(); await click(p,'bili-adjust');
    await p.eval('window.showDirectoryPicker=async()=> (await navigator.storage.getDirectory()).getDirectoryHandle("One batch",{create:true})');
    await gesture(p,'#bili-folder'); await check(p,'$id("bili-destination").textContent===i18n("batchDestination","One batch / Batch title")');
    await click(p,'bili-subfolder'); await check(p,'$id("bili-destination").textContent===i18n("batchDestination","One batch")');
    await click(p,'bili-subfolder');
    await click(p,'bili-start');
    const waitFiles = async folder => assert.ok(await until(async()=>Object.keys(await opfsFiles(p,folder)).length===2),folder);
    await waitFiles('One batch/Batch title');
    async function showsFolder(folder,completedCount,browserDirectory) {
        await gesture(p,'#downloads-toggle');
        const entries = '#downloads-history .download-entry[data-kind=bili]';
        await checkAllHistory(p,'document.querySelectorAll('+JSON.stringify(entries)+').length==='+completedCount);
        await gesture(p,entries+' > summary');
        await check(p,'document.querySelector('+JSON.stringify(entries+'[open] .download-location')+')?.innerText==='+JSON.stringify(folder));
        const child = entries+'[open] .download-child[data-state=done]';
        await check(p,'!!document.querySelector('+JSON.stringify(child)+')');
        await check(p,'document.querySelector('+JSON.stringify(child)+').querySelectorAll("[data-action=open-file],[data-action=show-file],[data-action=delete-file]").length==='+ (browserDirectory ? 3 : 0));
        await gesture(p,child+' [data-action=more]');
        const filename = '001 - Batch title · One.mp4';
        const fullLocation = browserDirectory ? path.join(browserDirectory,filename) : folder+' / '+filename;
        await check(p,'document.querySelector('+JSON.stringify(child+' .download-location')+')?.innerText==='+JSON.stringify(fullLocation));
        await gesture(p,'#downloads-close');
    }
    await showsFolder('One batch / Batch title',1);
    assert.deepEqual(Object.keys(await opfsFiles(p,'One batch/Batch title')).sort(),['001 - Batch title · One.mp4','002 - Batch title · Two.mp4']);
    assert.equal(await p.eval('SnagFolders.settings().then(c=>c.handle.name)'),'Local target');
    await chooseAll();
    await check(p,'$id("bili-destination").textContent===i18n("batchDestination","Local target / Batch title")');
    await p.eval('window.grants=[];FileSystemHandle.prototype.queryPermission=async()=>"prompt";FileSystemHandle.prototype.requestPermission=async function(){grants.push(navigator.userActivation.isActive);return "granted"}');
    await gesture(p,'#bili-start'); await waitFiles('Local target/Batch title');
    await showsFolder('Local target / Batch title',2);
    assert.deepEqual(await p.eval('grants'),[true]);
    await chooseAll();
    await p.eval('FileSystemHandle.prototype.requestPermission=async()=>{grants.push(navigator.userActivation.isActive);return "denied"}');
    await gesture(p,'#bili-start'); await check(p,'$id("folder-fallback").open');
    await gesture(p,'#folder-fallback button[value="cancel"]');
    assert.equal(await p.eval('document.querySelectorAll(".episode-row :checked").length'),2);
    await gesture(p,'#bili-start'); await check(p,'$id("folder-fallback").open'); await gesture(p,'#folder-fallback button[value="browser"]');
    const fallback = path.join(b.downloads,'Batch title');
    assert.ok(await until(()=>fs.readdirSync(fallback).filter(n=>n.endsWith('.mp4')).length===2));
    assert.deepEqual(fs.readFileSync(path.join(fallback,'002 - Batch title · Two.mp4')),fixture('video.mp4'));
    await showsFolder(await p.eval('i18n.folderBrowser')+' / Batch title',3,fallback);
    assert.equal(await p.eval('SnagFolders.settings().then(c=>c.handle.name)'),'Local target');
    await click(settings,'folder-reset'); await check(settings,'SnagFolders.settings().then(c=>c.mode==="browser" && !c.relative && !c.handle)');
    assert.deepEqual(p.errors,[]); assert.deepEqual(h.errors,[]);
    t.check('临时目录仅影响一批，子目录/零填充命名、每批一次真实点击授权、拒绝后保留选择并一键改存、恢复默认',true);
    await click(p,'bili-entry'); await check(p,'$id("bili-tabs").children.length===2');
    await p.eval(`$id("bili-tabs").children[1].click();
        document.querySelector('.episode-row[data-key="av44/p1"]').click();
        document.querySelector('.episode-parts .episode-row[data-key="BV1Local/p2"]').click();
        document.querySelector('.part-toggle').click(); $id("bili-tabs").children[0].click();`);
    await click(p,'bili-start');
    const second = path.join(fallback,'002 - Second.mp4'), shared = path.join(fallback,'004 - Shared · Two.mp4');
    assert.ok(await until(()=>fs.existsSync(second) && fs.existsSync(shared)));
    assert.deepEqual(fs.readFileSync(second),fixture('video.mp4')); assert.deepEqual(fs.readFileSync(shared),fixture('video.mp4'));
    await click(p,'bili-entry'); await check(p,'$id("bili-tabs").children.length===2 && !$id("bili-workbench").hidden');
    await p.eval(`document.querySelector('.episode-row[data-key="BV1Local/p1"]').click(); $id("bili-tabs").children[1].click();
        document.querySelector('.episode-row[data-key="av44/p1"]').click();`);
    await click(p,'bili-start');
    assert.ok(await until(()=>fs.existsSync(path.join(fallback,'004 - Second.mp4'))));
    assert.equal(await p.eval('mediaJobs.filter(b=>b.batch).at(-1).rows.length'),2);
    t.check('单组跨标签保留组内原序号和重复稿件的组内标题，跨组选集维持整份目录的去重顺序',true);
});
