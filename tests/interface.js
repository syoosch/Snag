'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch, intercept, serve, send, html, test} = require('./lib/harness');
const {panel, call, click, input, check, checkContrast, json} = require('./lib/bili-batch');
const {png} = require('./lib/images');

const viewport = (page,width,height) => page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
const theme = (page,value,motion='no-preference') => page.send('Emulation.setEmulatedMedia',{features:[
    {name:'prefers-color-scheme',value},{name:'prefers-reduced-motion',value:motion}
]});
async function press(page,key,code,keyCode) {
    const params = {key,code,windowsVirtualKeyCode:keyCode};
    const text = key==='Enter' ? '\r' : key===' ' ? ' ' : '';
    await page.send('Input.dispatchKeyEvent',{...params,type:text ? 'keyDown' : 'rawKeyDown',text});
    await page.send('Input.dispatchKeyEvent',{...params,type:'keyUp'});
}
async function screenshot(page,name) {
    if (!process.env.SNAG_UI_SCREENSHOTS) return;
    const folder = process.env.SNAG_UI_SCREENSHOTS;
    fs.mkdirSync(folder,{recursive:true});
    await page.eval(`(async()=>{
        await document.fonts.ready;
        await Promise.all([...document.images].filter(img=>img.complete && img.naturalWidth).map(img=>img.decode().catch(()=>{})));
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
    })()`);
    const {data} = await page.send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(folder,name+'.png'),Buffer.from(data,'base64'));
}
const fits = 'document.documentElement.scrollWidth<=innerWidth';

test('选集交互、主题与独立工具的窄屏布局',async t => {
    const browser = await launch({offline:true});
    t.defer(browser.close);
    const titles = ['山谷里的第一束光','海岸线上的风','潮汐之间','云海日落','从林间出发','沿湖漫步','蓝色时刻','雪后群山','黄昏的栈道','遥望海平线','听山间的一场雨','最后一班渡船'];
    const episodes = Array.from({length:116},(_,i)=>({
        bvid:'BV1Field'+i,aid:1000+i,cid:2000+i,title:titles[i%titles.length],duration:121+i*17,
        pic:'https://i0.hdslb.com/bfs/archive/'+i+'.jpg'
    }));
    episodes[5].pages = ['湖畔的清晨','午后回程'].map((part,i)=>({page:i+1,cid:9000+i,part,duration:90+i*32,first_frame:episodes[6+i].pic}));
    const videoData = {...episodes[2],pages:[{page:1,cid:episodes[2].cid}],ugc_season:{
        id:88,title:'山野影像集',ep_count:episodes.length,sections:[{id:9,title:'山野影像集',episodes}]
    }};
    const page = await browser.open('about:blank');
    await intercept(page,['https://*/*'],url => {
        const current = episodes.find(e=>url.pathname==='/video/'+e.bvid);
        if (!current) return json({code:-404});
        const state = {videoData:{...videoData,...current,pages:[{page:1,cid:current.cid}]}};
        return ['text/html; charset=utf-8','<!doctype html><title>山野影像集</title><script>window.__INITIAL_STATE__='+JSON.stringify(state)+'</script>'];
    });
    await page.send('Page.navigate',{url:'https://www.bilibili.com/video/'+videoData.bvid});
    const tab = await browser.tabId('/video/'+videoData.bvid);
    const covers = process.env.SNAG_UI_COVERS ? fs.readdirSync(process.env.SNAG_UI_COVERS).filter(f=>/\.jpe?g$/i.test(f))
        .slice(0,16).map(f=>fs.readFileSync(path.join(process.env.SNAG_UI_COVERS,f))) : [];
    const work = await panel(browser,tab,url=>{
        if (url.hostname !== 'i0.hdslb.com') return json({code:-404});
        const index = parseInt(path.basename(url.pathname),10);
        return covers.length ? ['image/jpeg',covers[index % covers.length]] : ['image/png',png(160,90,64+index%128)];
    },420);
    await check(work,'!$id("bili-entry").hidden');
    await click(work,'bili-entry');
    await check(work,'$id("bili-rows").children.length===116 && !!document.querySelector(".episode-cover img")?.naturalWidth');
    await checkContrast(work,['#bili-start','.work-badge']);
    await work.eval('window.first=$id("bili-rows").firstElementChild; first.querySelector("input").focus()');
    await press(work,' ','Space',32);
    assert.ok(await work.eval('first===$id("bili-rows").firstElementChild && first.contains(document.activeElement) && first.querySelector("input").checked && !$id("bili-start").disabled'));
    assert.equal(await work.eval('document.querySelector(".episode-row[aria-current]").textContent.includes(i18n.batchCurrent)'),true);
    await checkContrast(work,['#bili-start']);
    await work.eval('$id("bili-rows").children[4].click(); document.activeElement.blur()');
    for (const [width,height] of [[320,520],[420,864],[740,680]]) {
        await viewport(work,width,height);
        assert.ok(await work.eval(fits+' && $id("bili-list").clientHeight>=140 && $id("bili-start").getBoundingClientRect().bottom<=innerHeight'));
        for (const color of ['light','dark']) {
            await theme(work,color);
            assert.ok(await work.eval(`(()=>{
                const current=document.querySelector('.episode-row[aria-current]'), selected=first;
                const check=selected.querySelector('input'), text=selected.querySelector('.episode-text > span');
                return getComputedStyle(selected).backgroundColor!==getComputedStyle(current).backgroundColor &&
                    !current.querySelector('input').checked && check.checked && parseFloat(getComputedStyle(text).fontSize)>=14 &&
                    getComputedStyle(selected,'::after').width==='3px' && document.querySelector('#bili-destination').textContent.includes('山野影像集');
            })()`));
            if (width===420 && process.env.SNAG_UI_SCREENSHOTS) {
                await check(work,`[...document.querySelectorAll('.episode-cover')].filter(n=>n.getBoundingClientRect().top<$id('bili-list').getBoundingClientRect().bottom).every(n=>n.firstElementChild?.naturalWidth)`);
                await screenshot(work,'episodes-'+color);
            }
        }
    }
    t.check('116 集目录在三种栏宽可操作，当前播放、勾选及禁用动作在深浅主题可辨；空格勾选保留行和焦点',true);
    await input(work,'bili-search','云海');
    assert.equal(await work.eval('$id("bili-clear-search").hidden'),false);
    await click(work,'bili-clear-search');
    assert.ok(await work.eval('document.activeElement===$id("bili-search") && $id("bili-clear-search").hidden'));
    await theme(work,'dark','reduce');
    await click(work,'bili-adjust');
    assert.equal(await work.eval('getComputedStyle($id("bili-policy")).animationName'),'none');
    await work.eval('$id("bili-mode").focus()');
    await press(work,'Escape','Escape',27);
    assert.ok(await work.eval('$id("bili-policy").hidden && !$id("bili-workbench").hidden && document.activeElement===$id("bili-adjust")'));
    await press(work,'Escape','Escape',27);
    await check(work,'$id("bili-workbench").hidden && document.activeElement===$id("bili-entry")');
    await work.eval('$id("more").querySelector("summary").focus()');
    await press(work,'Enter','Enter',13);
    await check(work,'$id("more").open');
    await press(work,'Tab','Tab',9);
    await press(work,'Escape','Escape',27);
    assert.ok(await work.eval('!$id("more").open && document.activeElement===$id("more").querySelector("summary")'));
    t.check('搜索清除、嵌套设置和更多菜单按层退出，并遵循减少动态效果偏好',true);
    await page.send('Page.navigate',{url:'https://www.bilibili.com/video/'+episodes[83].bvid});
    await check(work,'batchRoute?.id==='+JSON.stringify(episodes[83].bvid)+' && !$id("bili-entry").hidden && !loading');
    await click(work,'bili-entry');
    await check(work,`(()=>{
        const list=$id('bili-list'), current=$id('bili-rows').querySelector('[aria-current]');
        if (!current || current.querySelector('.episode-number').textContent!=='84') return false;
        const row=current.getBoundingClientRect(), body=list.getBoundingClientRect();
        return list.scrollTop>0 && row.top>=body.top-1 && row.bottom<=body.bottom+1;
    })()`);
    await work.eval('$id("bili-list").scrollTop=0');
    await click(work,'bili-all');
    assert.equal(await work.eval('$id("bili-list").scrollTop'),0);
    t.check('从第 84 集打开长目录时当前集可见，手动滚回顶部勾选后位置保持',true);

    const site = await serve((req,res,url)=>{
        if (url.pathname==='/album') return html(res,'<script>document.title="山野影像集"</script><h1>山野影像集</h1>'+
            '<video controls preload="auto" title="海岸线上的风：从黎明出发，沿海岸走到最后一班渡船" poster="/photo/1"><source src="/quality-1080p60.mp4" label="1080p60" type=\'video/mp4; codecs="avc1.64002a"\'><source src="/quality-360.mp4" label="360p" type="video/mp4"></video>'+
            titles.slice(0,6).map((title,i)=>'<img width="240" alt="'+title+'" src="/photo/'+i+'">').join(''));
        if (url.pathname.startsWith('/photo/')) {
            const i=Number(path.basename(url.pathname));
            send(req,res,covers.length ? covers[i%covers.length] : png(800,450,80+i*15),covers.length ? 'image/jpeg' : 'image/png');
            return true;
        }
    });
    t.defer(site.close);
    await browser.open(site.origin+'/album');
    const localTab = await browser.tabId(site.origin+'/album');
    const resources = await panel(browser,localTab,null,460);
    await check(resources,'document.querySelector("#cards [data-kind=video] .download")?.offsetWidth');
    await resources.eval('document.querySelector("[data-filter=video]").click()');
    await check(resources,'document.querySelector("#cards .thumb img")?.naturalWidth');
    await resources.send('Emulation.setDeviceMetricsOverride',{width:460,height:460,deviceScaleFactor:2,mobile:false});
    await screenshot(resources,'resources');
    function cardGeometry() {
        const card = document.querySelector('#cards .resource[data-kind=video]:has(.download)'), root = card.getBoundingClientRect();
        return [root.height,...['.thumb','h3','.file-specs','.variant-controls','.download','.download-modes','.locate','.toggle-details'].map(s=>{
            const r = card.querySelector(s).getBoundingClientRect();
            return [r.x-root.x,r.y-root.y,r.width,r.height];
        })];
    }
    function clippedSizes(labels) {
        const field = document.querySelector('#cards .file-size'), value = field.firstElementChild || field;
        const original = value.textContent, range = document.createRange();
        try {
            return labels.filter(label=>{
                value.textContent = label;
                range.selectNodeContents(value.firstChild);
                const box = field.getBoundingClientRect();
                return [...range.getClientRects()].some(r=>r.left<box.left-1 || r.right>box.right+1 ||
                    r.top<box.top-1 || r.bottom>box.bottom+1);
            });
        } finally { value.textContent = original; }
    }
    async function job(state,extra={}) {
        const data = {state,bytes:950,total:1000,mode:'full',...extra};
        await resources.eval('receiveJobs('+ (state ? '[{...'+JSON.stringify(data)+',id:"ui-task",tabId,key:choice(groups.find(g=>g.kind==="video" && g.tracks.length)).key}]' : '[]') +')');
        await check(resources,'(document.querySelector("#cards .download-state").dataset.state || "")==='+JSON.stringify(state==='done' ? '' : state));
    }
    for (const width of [280,300,320,380,430,460,740]) {
        await viewport(resources,width,740);
        const sizes = ['26.3 KB','128.5 MB','2.3 GB','126.4–198.2 MB','980.5 MB–1.2 GB'];
        assert.deepEqual(await call(resources,clippedSizes,sizes.flatMap(size=>['约 ','About ','Approx. '].map(prefix=>prefix+size))),[],
            'size text clipped at '+width+'px');
        const geometry = await resources.eval('('+cardGeometry+')()');
        assert.ok(await resources.eval(`(()=>{
            const bar=document.querySelector('#cards .card-footer .action-row'), centers=[...bar.children].map(n=>{
                const r=n.getBoundingClientRect(); return r.y+r.height/2;
            });
            return Math.max(...centers)-Math.min(...centers)<1;
        })()`),'core actions share a line at '+width);
        const label = await resources.eval('document.querySelector("#cards .download").textContent');
        await click(resources,'multi');
        assert.deepEqual(await resources.eval('('+cardGeometry+')()'),geometry,'multi-select at '+width);
        await resources.eval('document.querySelector("#cards .check").focus()');
        await press(resources,' ','Space',32);
        assert.ok(await resources.eval('document.querySelector("#cards .check").checked && !$id("save-selected").disabled'));
        if (width===380) await screenshot(resources,'selection');
        await click(resources,'multi');
        for (const state of ['queued','downloading','processing','saving','done']) {
            await job(state,state==='done' ? {fileId:27,result:{size:1000,ext:'mp4'}} : {});
            assert.deepEqual(await resources.eval('('+cardGeometry+')()'),geometry,state+' at '+width);
            assert.equal(await resources.eval('document.querySelector("#cards .download").textContent'),label);
            assert.ok(await resources.eval(fits));
            if (state==='done') {
                assert.ok(await resources.eval('!document.querySelector("#cards .download").disabled && document.querySelector("#cards .download-state").matches(":empty")'));
                assert.ok(await resources.eval('document.activeElement===document.querySelector("#cards .download")'));
            } else {
                assert.ok(await resources.eval('document.querySelector("#cards .download").disabled && !!document.querySelector("#cards .download-state .job-message").offsetWidth'));
            }
            if (state==='downloading') {
                await resources.eval('window.cancelButton=document.querySelector("#cards .job-shortcut");cancelButton.focus()');
                await job(state,{bytes:960});
                await check(resources,'document.querySelector("#cards .job-message").textContent.includes("96%") && document.activeElement===cancelButton');
                assert.ok(await resources.eval(`(()=>{
                    const message=document.querySelector('#cards .job-message'), compact=message.querySelector('.job-compact'), range=document.createRange();
                    range.selectNodeContents(compact?.offsetWidth ? compact : message);
                    return range.getBoundingClientRect().right<=message.getBoundingClientRect().right+1;
                })()`),'percentage is visible at '+width);
                if (width===380) await screenshot(resources,'downloading');
            }
        }
        await job('');
    }
    t.check('280 至 740 px 下中英文估算大小和范围值完整，多选、排队、下载、合并、保存与完成时卡片及操作位置稳定，进度更新保留焦点',true);
    await viewport(resources,420,864);
    await resources.eval('document.querySelector("[data-filter=image]").click()');
    await check(resources,'$id("cards").classList.contains("image-grid") && document.querySelectorAll("#cards .thumb img").length>=4');
    const detail = '#cards .toggle-details';
    assert.ok(await resources.eval(`(()=>{const b=document.querySelector('${detail}');return b.title && b.textContent.trim()===b.title && b.offsetWidth>=24})()`));
    await screenshot(resources,'gallery');
    await resources.eval(`document.querySelector('${detail}').focus()`);
    await press(resources,'Enter','Enter',13);
    await check(resources,'document.querySelector("#cards .toggle-details").getAttribute("aria-expanded")==="true"');
    t.check('图片网格的图标按钮保留名称、悬停说明和键盘详情操作',true);

    for (const [file,selector] of Object.entries({
        'options.html':'#folder-current','playback.html':'#empty-player, #player','media-tool.html':'#files',
        'popup.html':'#currentTab','preview.html':'#regular','downloader.html':'#getURL_btn','mpd.html':'#parse',
        'm3u8.html':'#parse','json.html':'#format','install.html?guide':'.welcome'
    })) {
        const screen = await browser.open(browser.url(file),320,680);
        await check(screen,'!!document.querySelector('+JSON.stringify(selector)+')?.getClientRects().length',file);
        for (const color of ['light','dark']) {
            await theme(screen,color,'reduce');
            assert.ok(await screen.eval(fits),file+' at 320px in '+color);
            assert.equal(await screen.eval('getComputedStyle(document.documentElement).getPropertyValue("--motion-fast").trim()'),'0s');
        }
        if (file==='options.html') {
            await viewport(screen,1040,760); await theme(screen,'light');
            await screenshot(screen,'settings');
        }
        if (file==='popup.html') {
            await screen.eval('document.querySelector("#allTab").focus()');
            await press(screen,' ','Space',32);
            await check(screen,'document.querySelector("#allTab").getAttribute("aria-pressed")==="true" && document.querySelector("#allMediaList").classList.contains("TabShow")');
        }
        assert.deepEqual(screen.errors,[],file);
        await screen.close();
    }
    t.check('十个扩展页面在窄屏深浅主题下无横向溢出，经典弹窗分类可用键盘切换',true);
});
