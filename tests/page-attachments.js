'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch, serve, html, send, fixture, test, until} = require('./lib/harness');
const {call, check, click, panel} = require('./lib/bili-batch');

const officeMime = 'application/vnd.openxmlformats-officedocument.';
const pdf = label => Buffer.from('%PDF-1.4\n% '+label+'\n%%EOF\n');
const filter = 'document.querySelector("[data-filter=other]")';
const courseName = 'Week 4 materials';

test('文件分类的网页附件预选、抓取文件和混合批量保存', async t => {
    const files = new Map([
        ['/week/slides.pptx',[fixture('attachment.pptx'),officeMime+'presentationml.presentation']],
        ['/week/essay.docx',[fixture('attachment.docx'),officeMime+'wordprocessingml.document']],
        ['/morning/worksheet.pdf',[pdf('morning'),'application/pdf']],
        ['/afternoon/worksheet.pdf',[pdf('afternoon'),'application/pdf']],
        ['/get?id=archive',[fixture('attachment-archive.bin'),'application/zip']],
        ['/get?id=reading',[pdf('reading'),'application/pdf']],
        ['/frame/lab.xlsx',[fixture('attachment.xlsx'),officeMime+'spreadsheetml.sheet']],
        ['/week/extra.pdf',[pdf('extra'),'application/pdf']],
        ['/standalone.pdf',[pdf('unlinked'),'application/pdf']]
    ]);
    let holdSlides = false, releaseSlides;
    const standaloneHtml='<html><title>Activity overview</title><p>Exercise instructions</p></html>';
    const site = await serve((req,res,url) => {
        if (url.pathname==='/course') return html(res,[
            '<script>document.title="Week 4 materials"</script>',
            '<a href="/week/slides.pptx" download="Week 4.pptx">Lecture slides</a>',
            '<a href="/week/slides.pptx#preview">Same slides again</a>',
            '<a href="/week/essay.docx" title="下载">Essay brief</a>',
            '<a download="Worksheet.pdf" href="/morning/worksheet.pdf">Morning worksheet</a>',
            '<a download="Worksheet.pdf" href="/afternoon/worksheet.pdf">Afternoon worksheet</a>',
            '<a download="Exercises.zip" href="/get?id=archive">Exercise archive</a>',
            '<a type="application/pdf" href="/get?id=reading">Reading guide</a>',
            '<a href="/denied.pdf">Restricted notes</a>',
            '<a href="/login.pdf">Expired session</a>',
            '<a href="/mod/quiz/view.php?id=4">Start quiz</a>',
            '<a href="/mod/resource/view.php?id=5">View activity</a>',
            '<a href="/course/calendar">Course calendar</a>',
            '<a href="/banner.png">Page banner</a>',
            '<iframe src="/class-frame"></iframe>'
        ].join(''));
        if (url.pathname==='/class-frame') return html(res,'<a href="frame/lab.xlsx">Lab data</a>');
        if (url.pathname==='/plain') return html(res,'<script>document.title="Plain course"</script><a href="/mod/quiz/view.php?id=4">Start quiz</a><a href="/home">Home</a>');
        if (url.pathname==='/activity.html') { send(req,res,Buffer.from(standaloneHtml),'text/html'); return true; }
        if (url.pathname==='/denied.pdf') { res.writeHead(403); res.end('Forbidden'); return true; }
        if (url.pathname==='/login.pdf') {
            send(req,res,Buffer.from('<!doctype html><html><title>Sign in</title><form>Password</form></html>'),'application/octet-stream');
            return true;
        }
        const file=files.get(url.pathname+url.search);
        if (file) {
            if (holdSlides && url.pathname==='/week/slides.pptx') {
                holdSlides=false;
                releaseSlides=()=>send(req,res,...file);
            } else send(req,res,...file);
            return true;
        }
    });
    t.defer(site.close);
    const browser = await launch({offline:true}); t.defer(browser.close);
    const page = await browser.open(site.origin+'/plain'), tab = await browser.tabId('/plain');
    let p = await panel(browser,tab);
    const count = n => check(p,filter+' && !'+filter+'.hidden && Number('+filter+'.querySelector(".filter-count").textContent)==='+n);
    const names = () => p.eval('Array.from(document.querySelectorAll("#cards .resource h3"),n=>n.textContent)');
    const cardAction = (title,selector) => call(p,(title,selector)=>{
        const card=[...document.querySelectorAll('#cards .resource')].find(n=>n.querySelector('h3').textContent.includes(title));
        if (!card) throw new Error('Missing card '+title);
        card.querySelector(selector).click();
    },title,selector);
    await check(p,'!loading && frames.get(0)?.ready');
    await count(0);
    assert.ok(!await p.eval('document.querySelector("[data-filter=attachment]")'));
    assert.equal(await p.eval(filter+'.firstChild.textContent.trim()'),await p.eval('i18n.sideFiles'));
    await p.eval(filter+'.click()');
    await check(p,'$id("cards").children.length===0 && $id("batch").hidden');
    await p.eval('document.querySelector("[data-filter=video]").click()');
    await page.send('Page.navigate',{url:site.origin+'/course'});
    await count(9);
    await page.eval('document.querySelector("body").insertAdjacentHTML("beforeend",\'<a href="/week/extra.pdf">Extra handout</a>\')');
    await count(10);
    await click(p,'rescan'); await check(p,'scanLabel==="sideScanned"');
    assert.deepEqual(site.log.filter(row=>files.has(row.path) || ['/denied.pdf','/login.pdf'].includes(row.path)),[],
        'discovery and rescan must not GET or HEAD attachments');
    // Loading one link on the source page should merge its response metadata with the existing DOM link.
    await page.eval('Promise.all(["/week/essay.docx","/standalone.pdf"].map(url=>fetch(url).then(r=>r.arrayBuffer()).then(b=>b.byteLength)))');
    await check(browser.sw,'cacheData['+tab+']?.some(record=>record.url.endsWith("/standalone.pdf"))');
    await count(11);
    await p.eval(filter+'.click()');
    await check(p,'!$id("batch").hidden && $id("cards").children.length===11 && $id("select-all").indeterminate');
    assert.ok(await p.eval(`[...document.querySelectorAll('#cards .select-resource')].every(label=>
        getComputedStyle(label).borderWidth==='0px' && label.offsetWidth>=24)`),'plain file checkboxes retain a full click target without a second border');
    const titles=await names();
    assert.deepEqual(titles,['Lecture slides','Essay brief','Morning worksheet','Afternoon worksheet','Exercise archive',
        'Reading guide','Restricted notes','Expired session','Extra handout','Lab data','standalone.pdf'],
        'links retain page order, followed by links in the iframe, then captured-only files');
    assert.ok(!titles.some(n=>['Start quiz','View activity','Course calendar','Page banner'].includes(n)),titles);
    assert.ok(await p.eval('$id("attachment-destination").textContent.includes("Week 4 materials")'));
    assert.equal(await p.eval('document.querySelectorAll("#cards .check:checked").length'),10);
    assert.deepEqual(await p.eval('Array.from(document.querySelectorAll("#cards .resource:has(.check:not(:checked)) h3"),n=>n.textContent)'),['standalone.pdf']);
    await click(p,'select-all'); await check(p,'$id("select-all").checked && document.querySelectorAll("#cards .check:checked").length===11');
    await click(p,'select-all'); await check(p,'$id("save-selected").disabled && !document.querySelector("#cards .check:checked")');
    await cardAction('standalone.pdf','.check');
    await p.eval(filter+'.click()');
    await check(p,'document.querySelectorAll("#cards .check:checked").length===1 && document.querySelector("#cards .resource:has(.check:checked) h3").textContent==="standalone.pdf"');
    await call(page,()=>{
        const link=document.createElement('a');
        link.id='temporary-file'; link.href='/standalone.pdf'; link.textContent='Linked copy';
        document.body.append(link);
    });
    await check(p,'$id("cards").children.length===11 && document.querySelectorAll("#cards .check:checked").length===1 && document.querySelector("#cards .resource:has(.check:checked) h3").textContent==="Linked copy"');
    await page.eval('document.getElementById("temporary-file").remove()');
    await check(p,'$id("cards").children.length===11 && document.querySelectorAll("#cards .check:checked").length===1 && document.querySelector("#cards .resource:has(.check:checked) h3").textContent==="standalone.pdf"');
    t.check('空页保留文件入口；课程页十个附件自动预选，后台 PDF 可手选或全选，重复资源只列一次，再点分类保留选择',true);

    for (const width of [300,400]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:720,deviceScaleFactor:1,mobile:false});
        const layout = await call(p,async () => {
            await new Promise(requestAnimationFrame);
            const controls = document.querySelectorAll('.filter-row, .filter-row button, #batch, #batch label, #batch button, #attachment-destination');
            const edges = [...controls].filter(n=>n.getClientRects().length).map(n=>n.getBoundingClientRect());
            return {width:document.documentElement.clientWidth,content:document.documentElement.scrollWidth,
                left:Math.min(...edges.map(r=>r.left)),right:Math.max(...edges.map(r=>r.right))};
        });
        assert.ok(layout.content<=width && layout.left>=0 && layout.right<=layout.width+1,width+'px '+JSON.stringify(layout));
    }
    t.check('300 和 400 像素侧栏中的文件筛选及其计数、存放位置和批量操作都在可见宽度内',true);

    const history = () => p.eval('chrome.runtime.sendMessage({downloadHistory:"list"})');
    for (const category of ['all','other']) {
        const previous = new Set((await history()).map(job=>job.id));
        await p.eval('document.querySelector("[data-filter='+category+']").click()');
        await check(p,'[...document.querySelectorAll("#cards .resource")].some(card=>card.querySelector("h3").textContent==="Expired session" && !card.querySelector(".download").disabled)');
        await cardAction('Expired session','.download');
        assert.ok(await until(async ()=>(await history()).some(j=>!previous.has(j.id) && j.state==='failed' && j.error==='mediaAttachmentUnexpected')),
            'an HTML login form presented as a binary attachment must fail from '+category);
        assert.deepEqual(browser.files(),[],'login response from '+category+' was never saved');
    }
    t.check('从全部和文件分别点击登录失效的文档均显示失败',true);
    await cardAction('Expired session','.check');
    await cardAction('standalone.pdf','.check');
    await check(p,'$id("select-all").indeterminate && document.querySelectorAll("#cards .check:checked").length===10');
    holdSlides=true;
    await click(p,'save-selected');
    await check(p,'$id("batch-confirm").open');
    await p.eval('$id("batch-confirm").querySelector("[value=save]").click()');
    assert.ok(await until(()=>!!releaseSlides),'batch started a network request');
    await p.close();
    releaseSlides();
    const folder=path.join(browser.downloads,courseName);
    const completed = await until(()=>{
        if (!fs.existsSync(folder)) return;
        const names=fs.readdirSync(folder);
        if (names.length===9 && names.every(n=>!/\.(crdownload|tmp)$/.test(n))) return names;
    },25000);
    assert.ok(completed,'eight linked attachments and one captured-only file finished after the sidebar closed');
    const contents=completed.map(n=>fs.readFileSync(path.join(folder,n)));
    for (const [url,[expected]] of files) assert.ok(contents.some(bytes=>bytes.equals(expected)),url+' saved completely');
    for (const name of ['Week 4.pptx','Essay brief.docx','Exercises.zip','Reading guide.pdf','Worksheet.pdf','Worksheet (1).pdf','standalone.pdf']) {
        assert.ok(completed.includes(name),'expected '+name+' in '+completed.join(', '));
    }
    assert.deepEqual(browser.files(),[courseName],'no error page or unrelated resource saved outside the course directory');
    p=await panel(browser,tab);
    assert.ok(await until(async ()=>(await history()).some(j=>j.state==='failed' && j.sourceFailure?.status===403)),
        'the restricted attachment reports HTTP 403');
    assert.equal(site.log.filter(row=>row.path==='/login.pdf').length,2,'unchecked login item was not requested again');
    t.check('关闭侧栏后八份网页附件和一个后台 PDF 保存到同一课程目录，逐字节一致；同名文件保留，403 和登录页均未写入磁盘',true);

    await call(p,async () => {
        const root=await navigator.storage.getDirectory();
        const handle=await root.getDirectoryHandle('Course library',{create:true});
        await SnagFolders.configure({mode:'local',handle});
    });
    await p.eval(filter+'.click()');
    await check(p,'$id("attachment-destination").textContent.includes("Course library") && $id("attachment-destination").textContent.includes("Week 4 materials")');
    await click(p,'select-all'); await check(p,'$id("select-all").checked');
    await click(p,'select-all'); await check(p,'$id("save-selected").disabled');
    await cardAction('Morning worksheet','.check');
    await cardAction('Afternoon worksheet','.check');
    await click(p,'save-selected');
    const local = await until(()=>call(p,async courseName=>{
        const root=await navigator.storage.getDirectory();
        const target=await root.getDirectoryHandle('Course library');
        const folder=await target.getDirectoryHandle(courseName);
        const results={};
        for await (const [name,entry] of folder.entries()) if (entry.kind==='file') {
            results[name]=await (await entry.getFile()).text();
        }
        if (results['Worksheet.pdf']?.includes('%%EOF') && results['Worksheet (1).pdf']?.includes('%%EOF')) return results;
    },courseName),15000);
    assert.ok(local,'custom directory received both worksheets');
    assert.deepEqual(Object.values(local).sort(),[pdf('morning').toString(),pdf('afternoon').toString()].sort());
    assert.deepEqual(fs.readdirSync(folder).sort(),completed.sort(),'browser downloads unchanged by the custom save');
    t.check('已授权的自定义目录同样按顶层课程页建文件夹，两份同名讲义均完整写入',true);
    await page.send('Page.navigate',{url:site.origin+'/plain'});
    await check(p,'!loading && frames.get(0)?.ready');
    await count(0);
    await page.eval('fetch("/standalone.pdf").then(r=>r.arrayBuffer()).then(b=>b.byteLength)');
    await count(1);
    await p.eval('document.querySelector("[data-filter=video]").click()');
    await p.eval(filter+'.click()');
    await check(p,'$id("batch").hidden && $id("cards").children.length===1 && $id("cards").querySelector("h3").textContent==="standalone.pdf"');
    // A user can explicitly opt into capturing HTML. A captured page is a legitimate file in that case.
    await browser.sw.eval('(async()=>{const {Ext}=await chrome.storage.sync.get({Ext:[]});await chrome.storage.sync.set({Ext:[...Ext,{ext:"html",state:true,size:0,unit:"KB",operator:">="}]})})()');
    await check(browser.sw,'G.Ext.get("html")?.state');
    await page.eval('fetch("/activity.html").then(r=>r.text())');
    await count(2);
    await click(p,'multi'); await cardAction('activity.html','.check'); await click(p,'save-selected');
    const htmlCopy=await until(()=>p.eval('(async()=>{let dir=await navigator.storage.getDirectory();for(const name of ["Course library","Plain course"])dir=await dir.getDirectoryHandle(name);return (await (await (await dir.getFileHandle("activity.html")).getFile()).text())})()'));
    assert.equal(htmlCopy,standaloneHtml);
    t.check('仅有后台文件时初次打开不自动勾选；主动配置捕获的 HTML 保留原文件名和内容',true);
    assert.deepEqual(p.errors,[]);
});
