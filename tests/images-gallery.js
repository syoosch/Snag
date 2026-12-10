'use strict';

const assert=require('node:assert/strict');
const {launch,serve,send,html,fixture,test,until}=require('./lib/harness');
const {call,click,input,panel,check}=require('./lib/bili-batch');
const {png}=require('./lib/images');

test('图片主列表、折叠区、网页定位与响应式画廊',async t=>{
    const readerName='1537436ff4618d35a13b0f6699d54f03-秋日首页横幅.png';
    const readerPath='/'+encodeURIComponent(readerName);
    const files={
        '/pixel.png':png(1,1),'/tiny.png':png(22,24),'/rule.png':png(450,2),'/profile_images/a.png':png(180,180),
        '/badge.png':png(32,32),'/member.png':png(160,160),'/emote/one.png':png(100,100),'/bfs/face/face.png':png(300,300),
        '/cover.png':png(720,360),[readerPath]:png(480,320),'/scene.png':png(820,420),'/comment.png':png(240,180),
        '/off-page.png':png(580,490),'/unmounted.png':png(18,23,90,'metadata '.repeat(130))
    };
    const icon=png(16,16), header=Buffer.alloc(22);
    header.writeUInt16LE(1,2); header.writeUInt16LE(1,4); header[6]=header[7]=16;
    header.writeUInt16LE(1,10); header.writeUInt16LE(32,12); header.writeUInt32LE(icon.length,14); header.writeUInt32LE(22,18);
    files['/favicon.ico']=Buffer.concat([header,icon]);
    // Two GIF frames on a 31 × 24 logical screen, independent of CSS box dimensions.
    const gif=Buffer.from('4749463839611f001800800000000000ffffff21f90400080000002c000000000100010000020244010021f90400080000002c00000000010001000002024c01003b','hex');
    const site=await serve((req,res,u)=>{
        if (u.pathname==='/small') return html(res,'<img id="only" src="/tiny.png">');
        if (u.pathname==='/page') return html(res,'<script>document.title="Texture catalog"</script><style>.scene{width:150px;height:95px;background:url("/scene.png")} img{max-width:150px}video{width:170px}svg{width:26px;height:26px}</style>'+
            '<img src="/pixel.png"><img src="/rule.png"><img id="avatar" src="/profile_images/a.png"><img src="/bfs/face/face.png"><img src="/badge.png"><img alt="用户头像" src="/member.png"><img src="/favicon.ico"><img src="/emote/one.png"><img id="icon" src="/button.svg">'+
            '<article><img id="reader" alt="Reader photo" src="'+readerPath+'"><div id="scene" class="scene" aria-label="Scene"></div><video id="poster" aria-label="Poster" poster="/cover.png"></video>'+
            '<img alt="Comment attachment" src="/comment.png"><img alt="Image" src="/dance.gif"></article><figure><svg id="vector" aria-label="Image 2" viewBox="0 0 24 24"><path d="M2 2 L20 20 L2 20Z"/></svg><figcaption>Arrow</figcaption></figure>'+
            '<video src="/movie.mp4" preload="auto" muted></video>');
        if (u.pathname==='/button.svg') { send(req,res,Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10"/></svg>'),'image/svg+xml');return true; }
        if (u.pathname==='/dance.gif') {send(req,res,gif,'image/gif');return true;}
        if (u.pathname==='/movie.mp4') {send(req,res,fixture('video.mp4'),'video/mp4');return true;}
        if (files[u.pathname]) {send(req,res,files[u.pathname],u.pathname.endsWith('.ico')?'image/x-icon':'image/png');return true;}
    });
    t.defer(site.close);
    const b=await launch({offline:true});t.defer(b.close);
    const page=await b.open(site.origin+'/page'), p=await panel(b,await b.tabId('/page'));
    const act=async expr=>{await p.eval(expr);};
    const mainNames=()=>p.eval("Array.from(document.querySelectorAll('#cards .resource h3'),n=>n.textContent)");
    const byName=name=>'Array.from(rows.values()).find(r=>r.node.querySelector("h3").textContent==='+JSON.stringify(name)+')';
    const byUrl=end=>'groups.find(g=>g.tracks.some(t=>t.record.url.endsWith('+JSON.stringify(end)+')))';
    await act('selectFilter("image")');
    await check(p,'groups.filter(g=>g.noise).length===9 && frames.get(0).items.some(p=>p.role==="background")');
    assert.deepEqual(await mainNames(),[readerName,'scene.png','cover.png','comment.png','dance.gif']);
    assert.equal(await p.eval('filterButtons.get("image").textContent.split(" ").pop()'),'5');
    assert.equal(await p.eval('filterButtons.get("all").textContent.split(" ").pop()'),'6');
    await act('$id("small-images").querySelector("summary").click()');
    await check(p,'$id("small-image-cards").children.length===9');
    t.check('像素、分隔线、头像、徽章、小表情、favicon 与 SVG 可展开；主计数只含正文图、评论配图和动图',true);
    async function pickPage(selector,title) {
        await click(p,'pick');
        const [x,y]=await call(page,async s=>{
            const node=document.querySelector(s);
            node.scrollIntoView({block:'center',behavior:'instant'});
            await new Promise(requestAnimationFrame);
            const r=node.getBoundingClientRect();
            return [r.left+r.width/2,r.top+r.height/2];
        },selector);
        // The page receives picker mode through its port after the sidebar button returns.
        assert.ok(await until(async()=>{
            await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
            return call(page,s=>{
                const target=document.querySelector(s).getBoundingClientRect();
                const outline=document.querySelector('[data-snag-outline]')?.getBoundingClientRect();
                return outline && Math.abs(outline.top-target.top)<2 && Math.abs(outline.left-target.left)<2;
            },selector);
        }),'Picker highlights '+selector);
        await page.click(x,y);
        const matched=await until(()=>p.eval('!$id("selection-tools").hidden && $id("cards").children.length===1 && !!'+byName(title)));
        assert.ok(matched,selector+' expected '+title+'; displayed '+JSON.stringify(await mainNames()));
    }
    async function locate(title,selector) {
        await act(byName(title)+'.node.querySelector(".locate").click()');
        assert.ok(await until(()=>call(page,s=>{
            const r=document.querySelector(s).getBoundingClientRect(),h=document.querySelector('[data-snag-outline]')?.getBoundingClientRect();
            return h && Math.abs(r.top-h.top)<2 && Math.abs(r.width-h.width)<2;
        },selector)));
    }
    await pickPage('#icon','button.svg');
    let before=b.files(); await act(byName('button.svg')+'.node.querySelector(".download").click()');
    assert.match((await b.download(before,8000)).toString(),/<circle/);
    await pickPage('#vector','Arrow.svg');
    before=b.files(); await act(byName('Arrow.svg')+'.node.querySelector(".download").click()');
    assert.match((await b.download(before,8000)).toString(),/<path/);
    assert.ok(b.files().includes('Arrow.svg'));
    const texture=png(90,80,17,'x'.repeat(850000));
    await call(page,encoded=>{
        const box=document.createElement('div');box.id='local-texture';box.setAttribute('aria-label','图片 2');
        const blob=new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/jpeg'});
        box.style.cssText='width:90px;height:80px;background-image:url('+URL.createObjectURL(blob)+')';
        document.body.append(box);
    },texture.toString('base64'));
    await pickPage('#local-texture','Texture catalog.png');
    before=b.files(); await act(byName('Texture catalog.png')+'.node.querySelector(".download").click()');
    assert.deepEqual(await b.download(before,8000),texture);
    assert.ok(b.files().includes('Texture catalog.png'));
    t.check('内联 SVG 采用图注，Blob 图片跳过带序号的泛称并采用网页标题，误标 JPEG 的 PNG 仍按显示名保存为 PNG',true);
    await pickPage('#scene','scene.png'); await locate('scene.png','#scene');
    await pickPage('#poster','cover.png'); await locate('cover.png','#poster');
    await act('selectFilter("image");$id("small-images").open=false');
    t.check('真实网页点选可单独查看并保存外链和内联 SVG，样式表背景与视频封面均可点选、定位',true);
    await page.eval('Promise.all(["/off-page.png","/unmounted.png"].map(url=>fetch(url).then(r=>r.arrayBuffer())))');
    await check(p,'!!'+byUrl('/off-page.png')+' && !!'+byUrl('/unmounted.png'));
    // Force visibility only for already captured thumbnails; detached images have no DOM dimensions.
    await act("Array.from(rows.values()).find(r=>r.group.tracks[0].record.url.endsWith('/off-page.png'))?.node.scrollIntoView()");
    await check(p,byUrl('/off-page.png')+'.tracks[0].image.width===580');
    await act("Array.from(rows.values()).find(r=>r.group.tracks[0].record.url.endsWith('/unmounted.png'))?.node.scrollIntoView()");
    await check(p,byUrl('/unmounted.png')+'.noise && '+byUrl('/unmounted.png')+'.tracks[0].image.width===18');
    await input(p,'image-sort','pixels','change');
    assert.equal((await mainNames())[0],'scene.png');
    await input(p,'image-sort','size','change');
    assert.ok(await p.eval('Array.from($id("cards").children).map(n=>Array.from(rows.values()).find(r=>r.node===n).group.tracks[0].image.size).every((n,i,a)=>!i || a[i-1]>=n)'));
    await input(p,'image-format','GIF','change');assert.deepEqual(await mainNames(),['dance.gif']);
    await click(p,'multi'); await click(p,'select-all');
    assert.equal(await p.eval('selections.size'),1);
    await input(p,'image-format','','change');await input(p,'image-min','640','change');
    assert.deepEqual((await mainNames()).sort(),['cover.png','scene.png']);
    await act(byName('scene.png')+'.node.querySelector(".caption").click()');assert.equal(await p.eval('selections.size'),2);
    await click(p,'select-all');assert.equal(await p.eval('selections.size'),3);
    await input(p,'image-min','0','change');await click(p,'multi');
    t.check('网络图片解码后补齐分辨率并重新分层，尺寸与体积排序、GIF/长边筛选、整格勾选和全选均有效',true);
    const caption='秋天的芦苇滩和远处的山脉，是读者拍下的长幅插图';
    await call(page,title=>{
        const photo=document.getElementById('reader');
        photo.alt=title; photo.dataset.original='/reader-full.png';
    },caption);
    await input(p,'image-sort','page','change');
    await check(p,'$id("cards").firstElementChild.querySelector("h3").textContent==='+JSON.stringify(readerName)+' && $id("cards").firstElementChild.innerText.includes(i18n.imageOriginalAvailable)');
    assert.ok(!await p.eval('$id("cards").children[1].innerText.includes(i18n.imageOriginalAvailable)'));
    assert.equal(await p.eval('$id("cards").firstElementChild.querySelector("h3").title'),readerName);
    before=b.files();
    await act(byName('scene.png')+'.node.querySelector(".download").click()');
    assert.deepEqual(await b.download(before,8000),files['/scene.png']);
    await check(p,'$id("downloads-toggle").dataset.state==="done" && '+byName('scene.png')+'.node.querySelector(".download-state").matches(":empty") && !'+byName('scene.png')+'.node.querySelector(".download").disabled');
    for (const width of [300,400,600]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:780,deviceScaleFactor:1,mobile:false});
        for (const theme of ['light','dark']) {
            await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
            await p.eval('$id("cards").firstElementChild.scrollIntoView()');
            await check(p,'!!document.querySelector("#cards .thumb img")?.naturalWidth');
            const layout=await p.eval('({cols:getComputedStyle($id("cards")).gridTemplateColumns.split(" ").length,over:document.documentElement.scrollWidth>innerWidth,checker:getComputedStyle(document.querySelector(".thumb img")).backgroundImage})');
            assert.equal(layout.cols,width<510?2:3);assert.equal(layout.over,false);assert.match(layout.checker,/gradient/);
            const cards=await call(p,()=>Array.from(document.querySelectorAll('#cards > .resource'),card=>{
                const rect=selector=>card.querySelector(selector).getBoundingClientRect();
                const title=rect('h3'), thumb=rect('.thumb'), button=rect('.download');
                const summary=card.querySelector('.image-summary'), metadata=summary.getBoundingClientRect();
                const wholeFields=[...summary.children].every(field=>{
                    const range=document.createRange();
                    range.selectNodeContents(field);
                    return range.getClientRects().length===1;
                });
                return {thumb:thumb.top,title:title.top,metadata:metadata.top,button:button.top,wholeFields,
                    inOrder:thumb.bottom<=title.top && title.bottom<=metadata.top && metadata.bottom<=button.top,
                    inset:[thumb.left,title.left,metadata.left,button.left].map(x=>x-card.getBoundingClientRect().left)};
            }));
            for (let i=0;i<cards.length;i+=layout.cols) {
                const row=cards.slice(i,i+layout.cols);
                for (const part of ['thumb','title','metadata','button']) {
                    const positions=row.map(item=>item[part]);
                    assert.ok(Math.max(...positions)-Math.min(...positions)<=1,width+'px '+theme+' '+part+' top: '+positions);
                }
            }
            assert.ok(cards.every(item=>item.inOrder && item.wholeFields && Math.max(...item.inset)-Math.min(...item.inset)<=1));
        }
        await click(p,'image-layout');assert.equal(await p.eval('getComputedStyle($id("cards")).gridTemplateColumns.split(" ").length'),1);
        await click(p,'image-layout');await act('selectFilter("all")');
        assert.equal(await p.eval('$id("cards").firstElementChild.dataset.kind'),'video');
        const rect=()=>p.eval('(()=>{const r=document.querySelector("#cards .thumb").getBoundingClientRect();return [r.x,r.width,document.documentElement.scrollWidth<=innerWidth]})()');
        const all=await rect();await act('selectFilter("video")');assert.deepEqual(await rect(),all);assert.ok(all[2]);await act('selectFilter("image")');
    }
    t.check('300、400、600 像素下长短标题、有无原图提示的照片及操作对齐，深浅主题、列表与全部均无横向溢出',true);
    await page.send('Page.navigate',{url:site.origin+'/small'});
    await check(p,'!loading && $id("cards").children.length===0 && !$id("small-images").hidden && !$id("empty").getClientRects().length');
    await act('$id("small-images").querySelector("summary").click()');await check(p,'$id("small-image-cards").children.length>0');
    await input(p,'image-min','1280','change');
    await check(p,'$id("small-images").hidden && !$id("empty").hidden && $id("empty").textContent===i18n.imageNoMatch');
    await input(p,'image-min','0','change');
    await act('selectFilter("video")');
    await check(p,'!visible.length && !$id("empty").getClientRects().length');
    t.check('只有小图时可直接展开，空分类不显示提示，主动筛选图片无匹配时显示反馈',true);
    const tab=await b.tabId('/small');
    await b.sw.eval('chrome.storage.sync.set({maxLength:8})');
    await check(b.sw,'G.maxLength===8');
    await page.eval('fetch("/movie.mp4").then(r=>r.arrayBuffer())');
    await check(b.sw,'cacheData['+tab+']?.some(r=>r.url.endsWith("/movie.mp4"))');
    await page.eval('(async()=>{for(let i=0;i<28;i++) await (await fetch("/tiny.png?n="+i)).arrayBuffer()})()');
    await check(b.sw,'cacheData['+tab+']?.some(r=>r.url.endsWith("?n=27"))');
    assert.equal(await b.sw.eval('cacheData['+tab+'].length'),8);
    assert.ok(await b.sw.eval('cacheData['+tab+'].some(r=>r.url.endsWith("/movie.mp4"))'));
    t.check('同页图片超过实际配置的缓存上限后，仍保留先前抓到的视频',true);
    assert.deepEqual(p.errors,[]);
});
