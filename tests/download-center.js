'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {launch, serve, send, html, test, until, sha256} = require('./lib/harness');
const {check, checkAllHistory, click, panel} = require('./lib/bili-batch');
const {png} = require('./lib/images');

test('跨网站下载列表、后台图片批次与重启后的历史', async t => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'snag-history-test-'));
    t.defer(() => {
        const dir = fs.realpathSync(profile);
        if (path.dirname(dir) === fs.realpathSync(os.tmpdir()) && path.basename(dir).startsWith('snag-history-test-'))
            fs.rmSync(dir, {recursive:true, force:true, maxRetries:5, retryDelay:250});
    });
    const photos = Array.from({length:60}, (_,i) => png(260,160,i + 10));
    const pdf = Buffer.from('%PDF-1.4\nSnag download history\n%%EOF');
    const badge = '$id("downloads-toggle").dataset.state';
    const guideRow = '[...rows.values()].find(r=>r.group.tracks.some(t=>t.record.url.endsWith("/guide.pdf")))';
    const saveGuide = session => session.eval(guideRow+'.node.querySelector(".download").click()');
    let pending, release, failLast = false;
    const site = await serve(async (req,res,url) => {
        if (url.pathname === '/gallery') return html(res,
            photos.map((_,i) => '<img alt="Photo '+i+'" src="/photo-'+i+'.png">').join(''));
        if (url.pathname === '/reader') return html(res, '<a href="/ordinary.txt" download>ordinary</a>');
        const photo = /^\/photo-(\d+)\.png$/.exec(url.pathname);
        if (photo) {
            if (pending) await pending;
            if (+photo[1] === photos.length-1 && failLast) { res.writeHead(404); res.end(); }
            else send(req,res,photos[Number(photo[1])],'image/png');
            return true;
        }
        if (url.pathname === '/guide.pdf') { send(req,res,pdf,'application/pdf'); return true; }
        if (url.pathname === '/ordinary.txt') { send(req,res,Buffer.from('outside Snag'),'text/plain'); return true; }
    });
    t.defer(site.close);
    let b = await launch({offline:true,profile});
    t.defer(() => b.close());
    t.defer(() => release?.());
    const imageFiles = () => b.files().filter(file => file.endsWith('.png'));
    const gallery = await b.open(site.origin+'/gallery');
    await check(gallery,'document.images.length===60 && [...document.images].every(img=>img.complete && img.naturalWidth)');
    let p = await panel(b,await b.tabId('/gallery'));
    await p.eval('selectFilter("image")');
    await check(p,'selectableGroups().length===60');
    await click(p,'multi'); await click(p,'select-all'); await click(p,'save-selected');
    await check(p,'$id("batch-confirm").open');
    pending = new Promise(resolve => { release=resolve; });
    failLast = true;
    await p.eval('$id("batch-confirm").querySelector("[value=save]").click()');
    await p.close(); // No acknowledgement from the queue or the first file.
    const otherSite = site.origin.replace('127.0.0.1','localhost');
    let reader = await b.open(otherSite+'/reader');
    await reader.eval('fetch("/guide.pdf").then(r=>r.arrayBuffer()).then(b=>b.byteLength)');
    p = await panel(b,await b.tabId('/reader'));
    await click(p,'downloads-toggle');
    await check(p,'!!document.querySelector("#downloads-active [data-kind=images]")','another website sees the original batch before the first image finishes');
    assert.equal(await p.eval(badge),'active');
    await reader.eval('history.pushState({}, "", "/articles/guide")');
    await check(p,'sourcePageUrl.endsWith("/articles/guide")');
    await p.eval('selectFilter("other")');
    await check(p,'!!('+guideRow+')');
    await saveGuide(p);
    await check(p,'!!document.querySelector("#downloads-history [data-kind=browser]")');
    await check(p,'chrome.runtime.sendMessage({downloadHistory:"list"}).then(items=>items.some(item=>item.kind==="browser" && item.sourceUrl?.endsWith("/articles/guide")))');
    await reader.eval('document.querySelector("a").click()');
    assert.ok(await until(()=>b.files().includes('ordinary.txt')));
    await gallery.close(); await p.close();
    release(); pending = null;
    assert.ok(await until(()=>imageFiles().length===59,90000,300),'59 files saved with original page and both sidebars closed');
    t.check('60 张全选后立即关闭侧栏，从另一网站可看同一批进度，同时下载另一站的 PDF',true);

    p = await panel(b,await b.tabId('/articles/guide'));
    await check(p,badge+'==="idle"','returning to the sidebar after a partially failed batch');
    await click(p,'downloads-toggle');
    const batch = '#downloads-history [data-kind=images]';
    await check(p,'!!document.querySelector('+JSON.stringify(batch)+')');
    await p.eval('document.querySelector('+JSON.stringify(batch+' summary')+').click()');
    await check(p,'document.querySelectorAll(".download-child[data-state=failed]").length===1');
    await click(p,'downloads-close');
    await click(p,'downloads-toggle');
    await check(p,'!$id("downloads-scroll").hidden && document.querySelector('+JSON.stringify(batch+' details')+')?.open===false && !document.querySelector(".download-child")');
    await p.eval('document.querySelector('+JSON.stringify(batch+' summary')+').click()');
    await check(p,'document.querySelectorAll(".download-child").length===60 && document.querySelectorAll(".download-child[data-state=failed]").length===1');
    await checkAllHistory(p,'document.querySelectorAll("#downloads-history .download-entry").length===2');
    assert.ok(!await p.eval('$id("downloads-history").textContent.includes("ordinary.txt")'));
    assert.deepEqual(fs.readFileSync(path.join(b.downloads,'guide.pdf')),pdf);
    const childIds = () => p.eval('chrome.runtime.sendMessage({downloadHistory:"list"}).then(rows=>rows.find(r=>r.kind==="images").rows.map(r=>r.id))');
    const orderedIds = await childIds();
    t.check('图片失败明确列出，已保存的图按批次显示，普通浏览器下载不进入 Snag 历史',true);

    const renamed = await p.eval('chrome.runtime.sendMessage({downloadHistory:"list"}).then(rows=>rows.find(r=>r.kind==="images").rows.find(r=>r.state==="done"))');
    const oldPath = await b.sw.eval('chrome.downloads.search({id:'+renamed.fileId+'}).then(([item])=>item.filename)');
    assert.equal(path.dirname(oldPath),b.downloads);
    const portFile = path.join(profile,'DevToolsActivePort');
    const oldEndpoint = fs.existsSync(portFile) && fs.readFileSync(portFile,'utf8');
    await b.close();
    if (oldEndpoint) {
        assert.equal(b.cdp.disconnected,true,'close waits for the browser WebSocket to disconnect');
        assert.equal(fs.existsSync(portFile),false,'close retires its own discovery file');
        // A previous test run that crashed can leave this behind.
        fs.writeFileSync(portFile,oldEndpoint);
    }
    fs.renameSync(oldPath,path.join(profile,'downloads','renamed-image.png'));
    b = await launch({offline:true,profile});
    if (oldEndpoint) assert.notEqual(fs.readFileSync(portFile,'utf8'),oldEndpoint,'relaunch uses a fresh browser endpoint');
    reader = await b.open(otherSite+'/reader?reopened');
    p = await panel(b,await b.tabId('reader?reopened'));
    await click(p,'downloads-toggle');
    await checkAllHistory(p,'document.querySelectorAll("#downloads-history .download-entry").length===2');
    assert.deepEqual(await childIds(),orderedIds);
    await p.eval('document.querySelector('+JSON.stringify(batch+' summary')+').click()');
    const missingChild = batch+' .download-child[data-id="'+renamed.id+'"]';
    await check(p,'document.querySelector('+JSON.stringify(missingChild)+')?.dataset.missing==="true"',
        'a completed image renamed while the browser was closed remains in its batch as unavailable');
    assert.ok(!await p.eval('document.querySelector('+JSON.stringify(missingChild)+').querySelector("[data-action=open-file],[data-action=show-file],[data-action=delete-file]")'));
    failLast = false;
    const requestsBefore = site.log.length;
    pending = new Promise(resolve => { release=resolve; });
    await p.eval('document.querySelector("[data-action=retry-failed]").click()');
    await check(p,badge+'==="active"','retry is in progress');
    await click(p,'downloads-close');
    release(); pending = null;
    assert.ok(await until(()=>imageFiles().length===60,30000),'failed image retried after browser restart');
    await check(p,badge+'==="done"','finishing the entire batch shows a completion check');
    assert.ok(await p.eval('getComputedStyle(document.querySelector(".indicator-check")).display!=="none"'));
    const shownAt = Date.now();
    await check(p,badge+'==="idle"','completion check expires without opening the downloads panel');
    assert.ok(Date.now()-shownAt>=2000,'completion check was visible long enough to spot');
    assert.ok(await p.eval('$id("downloads-panel").hidden && getComputedStyle(document.querySelector(".indicator-check")).display==="none"'));
    t.check('批次完成后绿勾短暂亮起，下载列表始终未打开也会自动消退',true);
    await click(p,'downloads-toggle');
    assert.deepEqual(new Set(imageFiles().map(file=>sha256(fs.readFileSync(path.join(b.downloads,file))))),new Set(photos.map(sha256)));
    assert.ok(!site.log.slice(requestsBefore).some(entry=>/^\/photo-\d+\.png$/.test(entry.path) && entry.path!=='/photo-59.png'));
    await checkAllHistory(p,'document.querySelectorAll("#downloads-history .download-entry").length===2');
    await p.eval('document.querySelector('+JSON.stringify(batch+' summary')+').click()');
    await check(p,'document.querySelectorAll(".download-child[data-state=done]").length===60');
    await p.send('Emulation.setDeviceMetricsOverride',{width:300,height:720,deviceScaleFactor:1,mobile:false});
    assert.ok(await p.eval('document.documentElement.scrollWidth<=innerWidth'));
    assert.deepEqual(p.errors,[]);
    t.check('重开浏览器后可找回历史，只补下失败的那一张，60 个成品内容全部吻合',true);

    const history = () => p.eval('chrome.runtime.sendMessage({downloadHistory:"list"})');
    const native = (await history()).find(entry => entry.kind === 'browser');
    await b.sw.eval('chrome.downloads.erase({id:'+native.fileId+'})');
    assert.ok(await until(async () => (await history()).find(entry => entry.id === native.id)?.exists === false));
    assert.ok(fs.existsSync(path.join(b.downloads,'guide.pdf')));
    const browserRow = '#downloads-history [data-kind=browser]';
    await check(p,'document.querySelector('+JSON.stringify(browserRow)+')?.dataset.missing==="true"');
    for (const action of ['open-file','show-file','delete-file'])
        assert.equal(await p.eval('!!document.querySelector('+JSON.stringify(browserRow+' [data-action='+action+']')+')'),false);
    t.check('清除浏览器原生下载记录后，Snag 仍保留历史，并更新文件定位按钮',true);

    await p.eval('(() => {const group=document.querySelector('+JSON.stringify(batch+' details')+'); if (!group.open) group.querySelector("summary").click()})()');
    await check(p,'!!document.querySelector('+JSON.stringify(batch+' [data-action=clear]')+')');
    await p.eval('document.querySelector('+JSON.stringify(batch+' [data-action=clear]')+').click()');
    assert.ok(await until(async () => (await history()).every(entry => entry.kind !== 'images')));
    // A subsequent host snapshot must not bring back the cleared history.
    const host = (await b.targets()).find(target => target.url === b.url('media-host.html'));
    if (host) {
        const media = await b.attach(host.targetId,false);
        await media.eval('notify(true)');
        assert.ok((await history()).every(entry => entry.kind !== 'images'));
    }
    await b.close();
    b = await launch({offline:true,profile});
    reader = await b.open(otherSite+'/reader?history-cleared');
    p = await panel(b,await b.tabId('reader?history-cleared'));
    assert.deepEqual((await history()).map(entry => entry.id),[native.id]);
    await click(p,'downloads-toggle');
    await p.eval('window.confirm=()=>true;document.getElementById("downloads-clear").click()');
    assert.ok(await until(async () => (await history()).length === 0));
    assert.equal(imageFiles().length,60);
    assert.deepEqual(fs.readFileSync(path.join(b.downloads,'guide.pdf')),pdf);
    t.check('按批移除与清空历史都保留磁盘文件，浏览器重启后已清理的条目不会重现',true);

    await click(p,'downloads-close');
    await reader.eval('fetch("/guide.pdf").then(r=>r.arrayBuffer()).then(b=>b.byteLength)');
    await p.eval('selectFilter("other")');
    await check(p,'!!('+guideRow+')');
    await saveGuide(p);
    await check(p,badge+'==="done"','a new PDF finishes after a previous check has expired');
    await p.close();
    p = await panel(b,await b.tabId('reader?history-cleared'));
    await check(p,'!!'+badge,'newly opened sidebar has read the download overview');
    assert.equal(await p.eval(badge),'idle','old completion does not replay on reopening the sidebar');
    assert.ok((await history()).some(job=>job.state==='done'));
    await p.eval('selectFilter("other")');
    await check(p,'!!('+guideRow+')');
    await saveGuide(p);
    await check(p,badge+'==="done"','another newly saved PDF triggers a fresh check');
    await click(p,'downloads-toggle');
    assert.equal(await p.eval(badge),'idle','opening history acknowledges the reminder immediately');
    await checkAllHistory(p,'document.querySelectorAll("#downloads-history .download-entry").length===2');
    await click(p,'downloads-close');
    assert.equal(await p.eval(badge),'idle');
    t.check('快速保存也会提示，重开侧栏或查看下载列表后绿勾消失，历史仍在',true);

    const tabId = await b.tabId('reader?history-cleared');
    const startImage = index => {
        const name = 'photo-'+index+'.png';
        const request = {key:name,title:name,tabId,mode:'full',files:[{kind:'image',ext:'png',url:site.origin+'/'+name}]};
        return p.eval('mediaCommand("start",{request:'+JSON.stringify(request)+'})');
    };
    pending = new Promise(resolve => { release=resolve; });
    const cancel = await startImage(0);
    await check(p,badge+'==="active"','a transfer that can be cancelled is active');
    await p.eval('mediaCommand("cancel",{id:'+JSON.stringify(cancel.id)+'})');
    await check(p,badge+'!=="active"');
    assert.equal(await p.eval(badge),'idle','cancelling a transfer does not light the check');
    failLast = true;
    const fail = await startImage(59);
    await check(p,badge+'==="active"');
    release(); pending = null;
    await check(p,badge+'!=="active"');
    assert.equal(await p.eval(badge),'idle','a failed transfer does not light the check');
    const finalStates = new Map((await history()).map(job=>[job.id,job.state]));
    assert.deepEqual([finalStates.get(cancel.id),finalStates.get(fail.id)],['cancelled','failed']);
    t.check('进行中的任务显示进度，取消和失败都会回到普通下载图标',true);
});
