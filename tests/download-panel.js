'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch, serve, send, html, test, until} = require('./lib/harness');
const {call, click, check, panel} = require('./lib/bili-batch');

test('下载面板的分页、键盘操作、自定义目录与永久删除',async t => {
    const content = Buffer.from('Snag panel fixture');
    const site = await serve((req,res,url) => {
        if (url.pathname === '/panel-fixture') return html(res,'<p>Panel fixture</p>');
        if (url.pathname === '/paused.txt') {
            res.writeHead(200,{'Content-Type':'text/plain','Content-Length':16384,'X-Content-Type-Options':'nosniff'});
            res.write(Buffer.alloc(4096,65));
            return true;
        }
        send(req,res,content,'text/plain');
        return true;
    });
    t.defer(site.close);
    const b = await launch({offline:true});
    t.defer(b.close);
    await b.open(site.origin+'/panel-fixture');
    const tabId = await b.tabId('/panel-fixture');
    await checkFileIcons(b,tabId);
    t.check('同一条下载改名和完成时都重新取图标，较晚返回的旧图标不会覆盖成品图标',true);
    const p = await panel(b,tabId);
    const download = async filename => {
        const fileId = await call(b.sw,options=>chrome.downloads.download(options),{
            url:site.origin+'/'+filename,filename,saveAs:false
        });
        await call(p,message=>chrome.runtime.sendMessage(message),{
            downloadHistory:'associate',fileId,sourceUrl:site.origin+'/panel-fixture'
        });
        return fileId;
    };
    const historyCount = 'document.querySelectorAll("#downloads-history .download-entry").length';
    const byId = id => '.download-entry[data-id="browser-'+id+'"]';
    const node = selector => 'document.querySelector('+JSON.stringify(selector)+')';
    const use = selector => p.eval(node(selector)+'.click()');

    // Seed older custom-folder records through the same sidebar message used by a manual save.
    const olderCount = 40;
    for (let i = 0; i < olderCount; i++)
        assert.equal(await call(p,message=>chrome.runtime.sendMessage(message),{
            downloadHistory:'record',state:'done',title:'Local '+i,filename:'local-'+i+'.txt',
            sourceUrl:site.origin+'/panel-fixture',destination:{folder:'Course files',path:'Week 1'}
        }),true);
    const pausedId = await download('paused.txt');
    await call(b.sw,id=>chrome.downloads.pause(id),pausedId);
    const filename = 'Semester-notes-from-a-long-filename-for-a-narrow-sidebar.txt';
    const id = await download(filename);
    const saved = path.join(b.downloads,filename);
    assert.ok(await until(()=>fs.existsSync(saved)));
    const row = byId(id);
    const action = name => row+' [data-action='+name+']';
    await p.send('Emulation.setDeviceMetricsOverride',{width:320,height:480,deviceScaleFactor:1,mobile:false});
    await click(p,'downloads-toggle');
    await check(p,historyCount+'===1 && !!'+node('#downloads-history '+row)+' && '+node('#downloads-active '+byId(pausedId))+'?.dataset.state==="paused"');
    assert.ok(await p.eval(node('#downloads-more')+'.getClientRects().length>0'));
    const compactHeight = await p.eval(node('#downloads-panel')+'.getBoundingClientRect().height');
    const morePoint = await p.eval('(() => {const r=$id("downloads-more").getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()');
    await p.click(...morePoint);
    await check(p,historyCount+'>1 && $id("downloads-more").hidden && !$id("downloads-tail").hidden');
    assert.ok(!await p.eval('document.activeElement.closest(".download-entry")'),'mouse expansion does not force focus onto a history row');
    assert.ok(await p.eval(node('#downloads-panel')+'.getBoundingClientRect().height')>compactHeight);
    await p.eval(node(action('open-file'))+'.focus()');
    const firstPage = await p.eval(historyCount);
    const wheel = await p.eval(`(() => {
        const scroll = $id("downloads-scroll"), r = scroll.getBoundingClientRect();
        return {x:r.left+r.width/2,y:r.top+r.height/2,deltaX:0,deltaY:scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight+1};
    })()`);
    assert.ok(wheel.deltaY>1,'there is more history below the fold');
    await p.send('Input.dispatchMouseEvent',{type:'mouseWheel',...wheel});
    await check(p,historyCount+'>'+firstPage+' && $id("downloads-scroll").scrollTop>0');
    assert.ok(await p.eval('document.activeElement==='+node(action('open-file'))),'appending records preserves keyboard focus');
    assert.ok(await p.eval(historyCount)<olderCount+1,'scroll loads progressively');
    assert.ok(await until(async () => {
        for (const type of ['rawKeyDown','keyUp'])
            await p.send('Input.dispatchKeyEvent',{type,key:'End',code:'End',windowsVirtualKeyCode:35});
        return p.eval(historyCount+'==='+ (olderCount+1)+' && $id("downloads-tail").hidden');
    },12000),'keyboard scrolling reaches every history entry after one expansion');
    const names = await p.eval('[...document.querySelectorAll("#downloads-history .download-name")].map(n=>n.textContent)');
    assert.deepEqual(new Set(names),new Set([filename,...Array.from({length:olderCount},(_,i)=>'local-'+i+'.txt')]));
    await click(p,'downloads-close');
    await click(p,'downloads-toggle');
    await check(p,historyCount+'===1 && !!'+node('#downloads-history '+row));
    assert.equal(await p.eval(node('#downloads-panel')+'.getBoundingClientRect().height'),compactHeight);
    t.check('暂停任务置顶，点一次查看更多后滚轮和键盘均可连续翻阅，焦点保留，重新打开回到一条历史',true);

    const local = '#downloads-history [data-kind=manual]';
    await p.send('Emulation.setDeviceMetricsOverride',{width:600,height:1400,deviceScaleFactor:1,mobile:false});
    await p.eval('$id("downloads-more").focus()');
    const enter = {key:'Enter',code:'Enter',windowsVirtualKeyCode:13};
    await p.send('Input.dispatchKeyEvent',{...enter,type:'keyDown',text:'\r'});
    await p.send('Input.dispatchKeyEvent',{...enter,type:'keyUp'});
    await check(p,'document.activeElement.closest(".download-entry")===document.querySelectorAll("#downloads-history .download-entry")[1]',
        'keyboard expansion focuses the first newly displayed row');
    await check(p,historyCount+'>9 && ($id("downloads-scroll").scrollHeight>$id("downloads-scroll").clientHeight || $id("downloads-tail").hidden)',
        'a tall viewport fills automatically until scrolling is possible or history is exhausted');
    const localControls = '[data-action=open-file],[data-action=show-file],[data-action=delete-file]';
    assert.equal(await p.eval(node(local)+'.querySelectorAll('+JSON.stringify(localControls)+').length'),0);
    assert.notEqual(await p.eval(node(local)+'.dataset.missing'),'true');
    await use(local+' [data-action=more]');
    await check(p,node(local)+'?.innerText.includes("Course files")');
    await use(local+' [data-action=more]');
    assert.ok(!await p.eval(node(row)+'.innerText.includes('+JSON.stringify(b.downloads)+')'));
    await use(action('more'));
    await check(p,node(row)+'.innerText.includes('+JSON.stringify(saved)+')');
    await use(action('more'));
    t.check('自定义目录记录只显示保存位置，浏览器的完整路径按需查看',true);

    const tabKey = async () => {
        for (const type of ['keyDown','keyUp'])
            await p.send('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    };
    for (const width of [290,600]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:640,deviceScaleFactor:1,mobile:false});
        for (const theme of ['light','dark']) {
            await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
            await p.eval(node(action('open-file'))+'.focus()');
            const visited = [];
            for (let i = 0; i < 5; i++) {
                const name = await p.eval('document.activeElement.dataset.action');
                visited.push(name);
                if (name === 'delete-file') break;
                await tabKey();
            }
            assert.ok(visited.includes('show-file') && visited.includes('delete-file'),theme+' tab order at '+width);
            const fits = await call(p,selector=>{
                const row = document.querySelector(selector), rect = row.getBoundingClientRect();
                if (document.documentElement.scrollWidth>innerWidth || rect.left<0 || rect.right>innerWidth) return false;
                for (const action of ['open-file','show-file','delete-file']) {
                    const button = row.querySelector('[data-action='+action+']'), r = button.getBoundingClientRect();
                    if (!r.width || r.left<rect.left || r.right>rect.right+1) return false;
                    const hit = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                    if (!button.contains(hit)) return false;
                }
                return true;
            },row);
            assert.ok(fits,theme+' unobstructed actions at '+width);
        }
    }
    t.check('窄宽侧栏在浅深色下均可用 Tab 到达操作，三个文件按钮都在可点击范围',true);

    // Exercise the actual click handler without starting the tester's Windows default application.
    await p.eval('window.openedFile=null; chrome.downloads.open=id=>{window.openedFile=[id,navigator.userActivation.isActive];return Promise.resolve()}');
    const point = await call(p,selector=>{
        const button = document.querySelector(selector);
        button.scrollIntoView({block:'nearest'});
        const rect = button.getBoundingClientRect();
        return [rect.left+rect.width/2,rect.top+rect.height/2];
    },action('open-file'));
    await p.click(...point);
    assert.deepEqual(await p.eval('window.openedFile'),[id,true]);
    t.check('点击打开文件将当前下载 ID 和真实点击手势交给浏览器',true);

    const dialog = '#download-delete-confirm';
    await p.eval(`const removeFile = chrome.downloads.removeFile;
        window.removedFiles = [];
        chrome.downloads.removeFile = id => {removedFiles.push(id); return removeFile(id);}`);
    await use(action('delete-file'));
    await check(p,node(dialog)+'.open');
    const warning = await p.eval(node(dialog)+'.innerText');
    assert.match(warning,/permanent|永久/i);
    assert.match(warning,/recycle bin|回收站/i);
    const immediate = await call(p,(selector,trash) => {
        const dialog = document.querySelector(selector), button = document.querySelector(trash);
        dialog.querySelector('[value=cancel]').click();
        const ready = !dialog.open && !button.hasAttribute('aria-busy');
        button.click(); // Same task, before the queued native close event.
        return [ready,dialog.open];
    },dialog,action('delete-file'));
    assert.deepEqual(immediate,[true,true],'cancelling permits an immediate second click');
    await call(p,(selector,trash) => {
        const dialog = document.querySelector(selector), button = document.querySelector(trash);
        const closed = new MutationObserver(() => {
            if (dialog.open) return;
            closed.disconnect();
            const ready = !button.hasAttribute('aria-busy');
            button.click();
            window.reopenedAfterEscape = [ready,dialog.open];
        });
        closed.observe(dialog,{attributes:true,attributeFilter:['open']});
    },dialog,action('delete-file'));
    for (const type of ['rawKeyDown','keyUp'])
        await p.send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await check(p,'!!window.reopenedAfterEscape');
    assert.deepEqual(await p.eval('window.reopenedAfterEscape'),[true,true],'Escape permits an immediate second click');
    assert.deepEqual(fs.readFileSync(saved),content);
    assert.deepEqual(await p.eval('removedFiles'),[]);
    assert.ok(await p.eval('!!'+node(action('open-file'))));
    await use(dialog+' [value=delete]');
    await check(p,node(row)+'?.dataset.missing==="true"');
    assert.deepEqual(await p.eval('removedFiles'),[id],'only the confirmed operation deletes the file');
    assert.equal(fs.existsSync(saved),false);
    assert.equal(await p.eval(node(row)+'.querySelectorAll('+JSON.stringify(localControls)+').length'),0);
    assert.ok(await p.eval('getComputedStyle('+node(row+' .download-name')+').textDecorationLine.includes("line-through")'));
    await use(action('more'));
    assert.ok(await p.eval('!!'+node(action('clear'))));
    t.check('点取消或按 Esc 后可立即再次打开确认框，只有确认后才删除一次，历史行仍可移出',true);
    assert.deepEqual(p.errors,[]);
});

async function checkFileIcons(browser,tabId) {
    const p = await panel(browser,tabId);
    try {
        await call(p,() => {
            window.iconRecord = {kind:'browser',id:'icon-test',fileId:1,state:'downloading',
                filename:'partial.tmp',exists:true,startedAt:Date.now()};
            window.iconReplies = [];
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (message,...args) => message.downloadHistory === 'list'
                ? Promise.resolve([{...window.iconRecord}]) : send(message,...args);
            chrome.downloads.getFileIcon = () => new Promise(resolve => window.iconReplies.push(resolve));
        });
        await click(p,'downloads-toggle');
        await check(p,'iconReplies.length===1');
        await p.eval('iconRecord.filename="lecture.pdf"; document.dispatchEvent(new Event("visibilitychange"))');
        await check(p,'iconReplies.length===2');
        await p.eval('iconRecord.state="done"; document.dispatchEvent(new Event("visibilitychange"))');
        await check(p,'iconReplies.length===3');
        await p.eval('iconReplies[2]("img/icon32.png"); iconReplies[1]("img/icon16.png"); iconReplies[0]("img/icon16.png")');
        await check(p,'document.querySelector("#downloads-history .download-icon img")?.getAttribute("src")==="img/icon32.png"');
    } finally {await p.close();}
}
