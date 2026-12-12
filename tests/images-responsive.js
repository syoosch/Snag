'use strict';

const assert=require('node:assert/strict');
const {launch,serve,send,html,intercept,test,until,sleep}=require('./lib/harness');
const {call,click,input,panel,check}=require('./lib/bili-batch');
const {png}=require('./lib/images');

test('响应式正文图、跨域补抓与动态背景',async t=>{
    const gif=Buffer.from('47494638396178005a00800000000000ffffff21f90400080000002c000000000100010000020244010021f90400080000002c00000000010001000002024c01003b','hex');
    const cdn=await serve((req,res,url)=>{
        if (url.pathname==='/motion.gif') { send(req,res,gif,'image/gif');return true; }
        if (url.pathname==='/theme.css') {
            res.setHeader('Cache-Control','public, max-age=300');
            send(req,res,Buffer.from('.external .target{background-image:url("/motion.gif")}'),'text/css');return true;
        }
    });
    t.defer(cdn.close);
    const garb='https://i0.hdslb.com/bfs/garb/9c6.png', flag='https://abs.twimg.com/hashflags/topic/flower.png';
    const files={
        tile:[210,150],format:[1310,610],breakpoint:[800,400],density:[900,540],width:[1650,680],
        backdrop:[1580,820],poster:[1420,720],design:[680,750],comment:[720,480],action:[120,120],glyph:[96,96],
        first:[340,200],second:[420,300],third:[390,200]
    };
    const photos=Object.fromEntries(Object.entries(files).map(([name,size])=>[name,png(...size)]));
    const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 512"><rect width="1024" height="512" fill="navy"/></svg>');
    const site=await serve((req,res,url)=>{
        if (url.pathname==='/gallery') return html(res,[
            '<style>img{width:90px}.small{width:36px}.box{display:block;width:100px;height:60px}.wall{background-image:url(/backdrop.png)}.scenic .target{background-image:url(/first.png)}.theme{--paper:url(/third.png)}.variable{background-image:var(--paper)}.hover{color:red}</style>',
            Array.from({length:52},(_,i)=>'<img alt="Photo '+i+'" src="/tile.png?n='+i+'">').join(''),
            '<picture><source type="image/png" media="(min-width: 1px)" srcset="/format.png"><img alt="Avatar poster" src="/unused.png"></picture>',
            '<img alt="Breakpoint" srcset="/breakpoint.png 1x"><img alt="Retina" srcset="/density.png 2x"><img alt="Width set" sizes="200px" srcset="/width.png 1000w">',
            '<div class="box wall" aria-label="Backdrop" data-original="/unvisited.png"></div><video aria-label="Cover" poster="/poster.png"></video>',
            '<img alt="新头像分享 / 徽章设计稿" src="/design.png"><article><img class="small" alt="评论区配图" src="/comment.png"></article>',
            '<button><img class="small" src="/action.png"></button><img class="small" src="/glyph.png">',
            '<button><img id="icon" class="small" src="/plain.svg"></button><figure><img style="width:480px" alt="Vector artwork" src="/art.svg"></figure>',
            '<img src="'+garb+'"><img src="'+flag+'"><img alt="Comment animation" src="'+cdn.origin+'/motion.gif">',
            '<section id="activity"><div class="target box"></div>'+('<span class="leaf"></span>').repeat(360)+'</section>'
        ].join(''));
        if (url.pathname.endsWith('.svg')) {send(req,res,svg,'image/svg+xml');return true;}
        const data=photos[url.pathname.slice(1,-4)];
        if (data) {send(req,res,data,'image/png');return true;}
    });
    t.defer(site.close);
    const remote=url=>[garb,flag].includes(url.href)?['image/png',photos.design]:['text/plain','missing',404];
    const browser=await launch({offline:true});t.defer(browser.close);
    await browser.sw.eval('chrome.storage.sync.set({enable:false})');await check(browser.sw,'!G.enable');
    const page=await browser.open('about:blank');await intercept(page,['https://*/*'],remote);
    await page.send('Page.navigate',{url:site.origin+'/gallery'});
    await check(page,'document.images.length>60 && [...document.images].every(img=>img.complete && img.naturalWidth)');
    const id=await browser.tabId('/gallery');
    assert.equal(await page.eval('performance.getEntriesByName('+JSON.stringify(cdn.origin+'/motion.gif')+')[0].contentType || ""'),'');
    assert.ok(!await browser.sw.eval('(cacheData['+id+'] || []).some(r=>r.url.endsWith("motion.gif"))'));
    await browser.sw.eval('chrome.storage.sync.set({enable:true})');await check(browser.sw,'G.enable');
    let p=await panel(browser,id,remote,320);
    // The sidebar can finish loading before the page reports its first image list.
    await check(p,'!$id("rescan").disabled');
    await click(p,'rescan');await check(p,'scanLabel==="sideScanned"');
    const byName=name=>'groups.find(g=>g.imageTitle==='+JSON.stringify(name)+')';
    const names=()=>p.eval('Array.from($id("cards").children,c=>c.querySelector("h3").textContent)');
    await check(p,byName('Width set')+'?.tracks[0].image.width===1650');
    for (const [title,size] of [['Avatar poster',files.format],['Breakpoint',files.breakpoint],['Retina',files.density],['Width set',files.width]]) {
        const item=await p.eval(byName(title)+'.point');
        assert.deepEqual([item.width,item.height],size,title+' intrinsic pixels before image view');
    }
    const scanned=await p.eval(byName('Comment animation')+'.tracks[0]');
    assert.ok(scanned.record.fromPage && !scanned.record.responseType);assert.equal(scanned.image.format,'GIF');
    await p.eval('selectFilter("image")');
    assert.ok(!(await names()).includes('backdrop.png') && !(await names()).includes('format.png'));
    assert.equal(await p.eval(byName('Backdrop')+'.tracks[0].image.width'),0);
    assert.equal(await p.eval(byName('Cover')+'.tracks[0].image.width'),0);
    await input(p,'image-min','1280','change');
    await check(p,'$id("cards").children.length===4');
    assert.deepEqual((await names()).sort(),['backdrop.png','format.png','poster.png','width.png']);
    assert.equal(await p.eval('scrollY'),0);
    await p.close();
    p=await panel(browser,id,remote,320);
    await p.eval('selectFilter("image")');
    await check(p,byName('Backdrop')+'?.tracks[0].image.width===0');
    await input(p,'image-sort','pixels','change');
    await check(p,'$id("cards").firstElementChild.querySelector("h3").textContent==="backdrop.png" && '+byName('Cover')+'.tracks[0].image.width===1420');
    assert.deepEqual((await names()).slice(0,4),['backdrop.png','width.png','poster.png','format.png']);
    assert.equal(await p.eval('scrollY'),0);
    t.check('筛选前页面即返回 picture、1x、2x 与 w 描述符的真实像素；首屏外的背景与封面无需滚动也会参与尺寸排序和 1280 筛选',true);

    const total = await p.eval('Number(document.querySelector("[data-filter=image] .filter-count").textContent)');
    assert.ok(total > 45);
    assert.equal((await names()).length,45);
    await click(p,'multi'); await click(p,'select-all');
    assert.equal(await p.eval('$id("save-selected").textContent'),await p.eval('i18n.download')+' ('+total+')');
    await click(p,'save-selected');
    await check(p,'$id("batch-confirm").open');
    assert.equal(await p.eval('$id("batch-confirm-text").textContent'),await p.eval('i18n("confirmDownload",["'+total+'"])'));
    await p.eval('$id("batch-confirm").querySelector("[value=cancel]").click()');
    await click(p,'load-more');
    // The tile.png query variants now share a filename. Compare the selected resources themselves.
    const checkedKeys = () => p.eval('[...rows.values()].filter(r=>r.node.closest("#cards") && r.node.querySelector(".check").checked).map(r=>r.group.key).sort()');
    assert.equal((await checkedKeys()).length,total);
    await p.eval('$id("cards").lastElementChild.querySelector(".check").click()');
    const selected = await checkedKeys();
    assert.equal(selected.length,total-1);
    for (const order of ['size','page','pixels']) {
        await input(p,'image-sort',order,'change');
        assert.deepEqual(await checkedKeys(),selected,'selection after sorting by '+order);
        assert.ok(await p.eval('$id("select-all").indeterminate'));
    }
    await click(p,'multi');
    t.check('全选覆盖尚未展开的主图，批量保存数量准确，换排序保留逐张勾选和已展开的列表',true);

    await input(p,'image-min','640','change');
    for (const title of ['format.png','design.png','comment.png','breakpoint.png','density.png']) assert.ok((await names()).includes(title),title);
    await input(p,'image-sort','page','change');await input(p,'image-min','0','change');
    const folded=await p.eval('groups.filter(g=>g.noise).map(g=>g.tracks[0].record.url)');
    for (const url of [garb,flag,...['action.png','glyph.png','plain.svg'].map(name=>site.origin+'/'+name)]) assert.ok(folded.includes(url),url);
    assert.deepEqual(await page.eval('[icon.naturalWidth,icon.naturalHeight,icon.clientWidth]'),[300,150,36]);
    await page.eval('document.querySelector("img[src*=glyph]").classList.remove("small")');
    await check(p,'groups.some(g=>g.tracks[0].record.url.endsWith("/glyph.png") && !g.noise)');
    await page.eval('document.querySelector("img[src*=glyph]").classList.add("small")');
    await check(p,'groups.some(g=>g.tracks[0].record.url.endsWith("/glyph.png") && g.noise)');
    assert.ok(!await p.eval(byName('Vector artwork')+'.noise'));
    await p.eval('$id("small-images").open=true');await check(p,'$id("small-image-cards").children.length>=5');
    await input(p,'image-format','GIF','change');assert.deepEqual(await names(),['motion.gif']);
    t.check('无 Timing MIME 的跨域 GIF 可按格式筛出；高分屏按钮、外链 SVG、装扮与话题图标折叠，标题含头像或 Avatar 的大图和评论动图仍在主列表',true);

    const world=await until(()=>page.isolated(browser.extId));
    assert.ok(world);
    await page.eval('window.activityStats={descendants:0,publishes:0};const originalStyle=getComputedStyle,describeImage=SnagPageImages.describe;'+
        'window.getComputedStyle=function(node,...args){if (node.matches(".leaf")) activityStats.descendants++;return originalStyle.call(this,node,...args)};'+
        'SnagPageImages.describe=function(...args){activityStats.publishes++;return describeImage(...args)}',world);
    await page.eval('(async()=>{const activity=document.querySelector("#activity");for(let i=0;i<12;i++){'+
        'activity.style.transform="translateX("+i+"px)";activity.classList.toggle("hover");activity.firstElementChild.style.opacity=String(i/16);'+
        'const span=document.createElement("span");activity.append(span);span.remove();await new Promise(ok=>setTimeout(ok,65))}})()');
    await sleep(300);
    assert.deepEqual(await page.eval('activityStats',world),{descendants:0,publishes:0});
    const current=()=>p.eval('frames.get(0).items.filter(i=>i.role==="background").map(i=>i.current)');
    const target=async name=>assert.ok(await until(async()=>(await current()).includes(site.origin+'/'+name+'.png')),name);
    await page.eval('document.querySelector("#activity").classList.add("scenic")');await target('first');
    await page.eval('document.querySelector(".target").style.backgroundImage="url(/second.png)"');await target('second');
    await page.eval('const replacement=document.createElement("div");replacement.className="box";replacement.style.backgroundImage="url(/third.png)";document.querySelector(".target").replaceWith(replacement)');await target('third');
    assert.ok(!(await current()).includes(site.origin+'/second.png'));
    await input(p,'image-format','','change');await click(p,'rescan');await check(p,'scanLabel==="sideScanned"');
    await input(p,'image-sort','pixels','change');await click(p,'load-more');
    await p.eval('Array.from(rows.values()).find(r=>r.group.tracks[0].record.url.endsWith("/third.png")).node.querySelector(".locate").click()');
    await check(page,'!!document.querySelector("[data-snag-outline]")');
    await page.eval('document.querySelector("#activity .box").remove()');
    assert.ok(await until(async()=>!(await current()).includes(site.origin+'/third.png')));
    t.check('360 个后代上的 transform、非背景 class 和无关移除产生零次后代样式检查、零次图片发布；祖先样式、行内背景、替换和移除均可跟随与定位',true);
    await page.eval('const host=document.createElement("div");host.id="styles";host.append(document.createElement("div"));host.firstChild.className="target box variable";document.body.append(host)');
    await page.eval('styles.className="theme"');await target('third');
    await page.eval('styles.className=""');assert.ok(await until(async()=>!(await current()).includes(site.origin+'/third.png')));
    await call(page,href=>new Promise(ok=>{const link=document.createElement('link');link.rel='stylesheet';link.onload=ok;link.href=href;document.head.append(link);}),cdn.origin+'/theme.css');
    assert.equal(await call(page,href=>{
        const sheet=[...document.styleSheets].find(s=>s.href===href);
        try {return sheet.cssRules.length;} catch (error) {return error.name;}
    },cdn.origin+'/theme.css'),'SecurityError');
    await page.eval('styles.className="external"');
    assert.ok(await until(async()=>(await current()).includes(cdn.origin+'/motion.gif')));
    await page.eval('styles.className=""');
    assert.ok(await until(async()=>!(await current()).includes(cdn.origin+'/motion.gif')));
    t.check('祖先切换 CSS 图片变量和跨域样式表时，已有缓存的背景也能进入和退出网页定位列表',true);
    assert.ok(!site.log.some(r=>r.path==='/unvisited.png' || r.path==='/unused.png'));
    assert.deepEqual(p.errors,[]);
});
