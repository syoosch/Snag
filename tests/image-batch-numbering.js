'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,serve,html,send,test,until} = require('./lib/harness');
const {call,check,checkAllHistory,click,host,input,panel} = require('./lib/bili-batch');
const {png} = require('./lib/images');

test('图片批次的网页顺序编号、真实扩展名和重试',async t => {
    const first = png(240,180,10), last = png(640,480,60);
    const files = {'/first.jpg':first,'/middle.png':png(300,200,30),'/last.gif':last};
    let failLast = false, middleName;
    const site = await serve((req,res,url) => {
        if (url.pathname === '/gallery') return html(res,'<a href="/missing.png"><img alt="First" src="/first.jpg"></a>'+
            '<img alt="Middle" src="/middle.png"><img alt="Last" src="/last.gif">');
        if (url.pathname === '/guide.pdf') {send(req,res,Buffer.from('%PDF-1.4\n%%EOF'),'application/pdf');return true;}
        if (url.pathname === '/missing.png' || url.pathname === '/last.gif' && failLast) {
            res.writeHead(404);res.end();return true;
        }
        if (files[url.pathname]) {
            const headers = url.pathname === '/middle.png' && middleName ? {'Content-Disposition':'inline; filename="'+middleName+'"'} : {};
            send(req,res,files[url.pathname],'image/png',headers); return true;
        }
    });
    t.defer(site.close);
    const b = await launch({offline:true});
    t.defer(b.close);
    const background = await host(b);
    const page = await b.open(site.origin+'/gallery');
    await check(page,'document.images.length===3 && [...document.images].every(img=>img.naturalWidth)');
    const p = await panel(b,await b.tabId('/gallery'));
    await p.eval('selectFilter("image")');
    await check(p,'selectableGroups().length===3 && groups.some(g=>g.originals?.some(u=>u.endsWith("/missing.png")))');
    await click(p,'multi');
    assert.equal(await p.eval('$id("image-number").checked'),false);
    assert.equal(await p.eval('$id("image-number-option").hidden'),false);
    await call(p,() => {
        for (const title of ['Last','First']) {
            const row = [...rows.values()].find(r=>r.group.point?.title===title);
            row.node.querySelector('.check').click();
        }
    });
    await call(p,async () => {
        await chrome.storage.sync.set({TitleName:true,downFileName:'site-${fileName}.${ext}'});
    });
    await check(p,'G.TitleName && G.downFileName.startsWith("site-")');
    await click(p,'save-selected');
    await check(background,'[...jobs.values()].filter(j=>j.imageBatch && j.state==="done").length===2');
    assert.deepEqual(b.files().sort(),['site-first.png','site-last.png']);
    t.check('默认关闭编号；只保存已选的两张图，保留命名模板并识别实际后缀',true);

    await click(p,'image-folder');
    await click(p,'image-number');
    await input(p,'image-sort','pixels','change');
    await check(p,'[...rows.values()].some(r=>r.node===$id("cards").firstElementChild && r.group.tracks[0].record.url.endsWith("/last.gif"))');
    const dir = path.join(b.downloads,'Snag test');
    failLast = true;
    await click(p,'save-selected');
    await check(background,'[...jobs.values()].some(job=>job.title.startsWith("002 - ") && job.state==="failed" && job.retryStored)');
    const firstFile = path.join(dir,'001 - site-first.png'), lastFile = path.join(dir,'002 - site-last.png');
    assert.ok(await until(()=>fs.existsSync(firstFile)));
    assert.deepEqual(fs.readFileSync(firstFile),first);
    assert.ok(site.log.some(r=>r.path==='/missing.png'),'the missing original exercised the fallback');
    assert.deepEqual(fs.readdirSync(dir),['001 - site-first.png']);
    t.check('反向勾选后按像素排序，文件仍按网页顺序从 001 连续编号；原图失败沿用号码和实际 PNG 后缀',true);

    // The browser can finish writing 001 before the host reports it as done.
    // Restart only once both outcomes and the retry are visible in the history journal.
    await check(p,`chrome.runtime.sendMessage({downloadHistory:'list'}).then(rows=>rows.some(batch=>
        batch.kind==='images' && batch.state==='failed' && batch.rows.length===2 &&
        batch.rows[0].state==='done' && batch.rows[1].state==='failed' && batch.rows[1].retryStored))`);
    await b.sw.eval('chrome.offscreen.closeDocument()');
    failLast = false;
    await click(p,'downloads-toggle');
    await checkAllHistory(p,'!!document.querySelector("#downloads-history [data-kind=images][data-state=failed] summary")');
    await p.eval('document.querySelector("#downloads-history [data-kind=images][data-state=failed] summary").click()');
    await check(p,'!!document.querySelector("[data-action=retry-failed]")');
    await p.eval('document.querySelector("[data-action=retry-failed]").click()');
    assert.ok(await until(()=>fs.existsSync(lastFile),15000),'retried image saved with its original number');
    assert.deepEqual(fs.readFileSync(lastFile),last);
    assert.deepEqual(fs.readdirSync(dir).sort(),['001 - site-first.png','002 - site-last.png']);
    t.check('从持久重试记录恢复后，仅补存失败的 002，子目录和文件名保持一致',true);

    const pageOrder = () => call(p,() => {
        const images = ['First','Middle','Last'].map(title => {
            const group = groups.find(item=>item.point?.title===title);
            return title==='Middle' ? group : {...group,point:null,order:Infinity};
        });
        return imageBatchItems(images,true).map(item=>new URL(item.file.url).pathname);
    });
    for (const sort of ['size','pixels','page']) {
        await input(p,'image-sort',sort,'change');
        assert.deepEqual(await pageOrder(),['/middle.png','/last.gif','/first.jpg']);
    }
    t.check('无网页位置的图片排在可定位图片之后，三种显示排序均沿用原有的页序规则',true);

    await click(p,'downloads-close');
    await page.eval('fetch("/guide.pdf").then(r=>r.arrayBuffer()).then(()=>true)');
    await p.eval('selectFilter("all")');
    await call(p,async () => {await SnagFolders.configure({mode:'browser',relative:'Mixed'});});
    await check(p,'batchFolder?.config.relative==="Mixed" && [...rows.values()].some(r=>r.group.tracks[0]?.record.url.endsWith("/guide.pdf"))');
    await click(p,'multi');
    await call(p,() => {
        for (const name of ['/first.jpg','/guide.pdf']) {
            const row = [...rows.values()].find(r=>r.group.tracks[0]?.record.url.endsWith(name));
            row.node.querySelector('.check').click();
        }
    });
    assert.ok(await p.eval('$id("image-number").checked && $id("image-number-option").hidden'));
    await click(p,'save-selected');
    const mixed = path.join(b.downloads,'Mixed');
    assert.ok(await until(()=>fs.existsSync(path.join(mixed,'site-first.png')) && fs.existsSync(path.join(mixed,'site-guide.pdf'))));
    assert.deepEqual(fs.readdirSync(mixed).sort(),['site-first.png','site-guide.pdf']);
    t.check('混选图片与 PDF 时，先前已勾选的编号选项隐藏且不影响文件名',true);

    // Fail at the destination after the response name is known; a fresh host can only use the persisted retry.
    const activeHost = (await b.targets()).find(target=>target.url===b.url('media-host.html'));
    const failing = await b.attach(activeHost.targetId,false);
    await failing.eval('save=async () => { throw new Error("mediaSaveFailed"); }');
    await p.eval('chrome.storage.sync.set({TitleName:false})');
    await check(p,'!G.TitleName');
    middleName = 'accepted-name.jpg';
    const batch = await call(p,async () => {
        const imageBatch = crypto.randomUUID();
        const image = groups.find(g=>g.kind==='image' && choice(g).record.url.endsWith('/middle.png'));
        await mediaCommand('imageBatchStart',{request:{imageBatch,tabId,windowId,sourceUrl:sourcePageUrl,
            items:imageBatchItems([image],true),destination:{path:'Retry'}}});
        return imageBatch;
    });
    const child = await until(()=>call(failing,batch=>[...jobs.values()].find(j=>j.imageBatch===batch && j.state==='failed' && j.retryStored)?.id,batch));
    assert.ok(child);
    assert.equal(await call(failing,id=>jobs.get(id).title,child),'001 - accepted-name.png');
    await b.sw.eval('chrome.offscreen.closeDocument()');
    middleName = 'changed-later.jpg';
    await call(p,(id,key)=>mediaCommand('imageBatchRetry',{id,keys:[key]}),batch,child);
    const retryDir = path.join(b.downloads,'Retry'), retried = path.join(retryDir,'001 - accepted-name.png');
    assert.ok(await until(()=>fs.existsSync(retried),15000));
    assert.deepEqual(fs.readdirSync(retryDir),['001 - accepted-name.png']);
    assert.deepEqual(fs.readFileSync(retried),files['/middle.png']);
    t.check('已取得响应文件名后保存失败，后台重建、服务器改名后重试仍沿用原文件名、编号和真实后缀',true);
});
