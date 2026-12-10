'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {launch,serve,send,html,intercept,test,until}=require('./lib/harness');
const {call,click,check,panel,host}=require('./lib/bili-batch');
const {png}=require('./lib/images');

test('仅按需读取原图、来源预览与按页批量存图',async t=>{
    const thumb=png(320,200,21), large=png(640,400,42), original=png(1200,820,81), protectedImage=png(460,350,22);
    const twitter='https://pbs.twimg.com/media/Photo?format=png&name=small';
    const twLarge=twitter.replace('small','large'), twOrig=twitter.replace('small','orig');
    const biliOrig='https://i0.hdslb.com/bfs/new_dyn/abc123.png', bili=biliOrig+'@320w_200h.webp';
    const biliMirrorOrig=biliOrig.replace('i0.','i1.'), biliMirror=biliMirrorOrig+'@160w_100h.webp';
    const transcodes=['@.webp','@.avif','@progressive.webp','@q_80.webp'].map(s=>biliOrig+s);
    const mini=png(160,100,21);
    const master='https://i.pximg.net/c/360x360_70/img-master/img/2025/01/03/01/02/03/12345_p0_master1200.jpg';
    const uncropped=master.replace('/c/360x360_70','');
    const pixOrig='https://i.pximg.net/img-original/img/2025/01/03/01/02/03/12345_p0.png';
    const remoteLog=[];
    let refusePixiv=false;
    function remote(url,request) {
        remoteLog.push({url:url.href,method:request.method});
        if ([biliOrig,biliMirrorOrig].includes(url.href)) return ['text/plain','unavailable',403];
        if (url.href===biliMirror) return ['image/png',mini];
        if (transcodes.includes(url.href) || url.href===uncropped) return ['image/png',large];
        if (url.href===pixOrig && refusePixiv) return ['text/plain','missing',404];
        if ([twOrig,pixOrig].includes(url.href)) return ['image/png',original];
        if ([twitter,twLarge,bili,master].includes(url.href)) return ['image/png',url.href===twLarge?large:thumb];
        return ['text/plain','missing',404];
    }
    let stallClosed=false, holdMissing=false, releaseMissing;
    const site=await serve((req,res,u)=>{
        if (u.pathname==='/gallery') return html(res,'<script>document.title="Art: 01 / Winter"</script>'+
            '<style>img{max-width:120px}</style><meta name="preload-data" content=\''+JSON.stringify({illust:{12345:{urls:{original:pixOrig}}}})+'\'>'+
            '<img alt="Tweet" src="'+twitter+'"><img alt="Dynamic" src="'+bili+'"><img alt="Illustration" src="'+master+'">'+
            '<a href="/missing.png"><img alt="Protected" src="/private.png" data-original="/login.png"></a>'+
            '<picture><source srcset="/responsive.png 1x, /retina.png 2x"><img alt="Responsive" src="/responsive.png"></picture>'+
            '<img id="lazy" alt="Lazy" src="/placeholder.png" data-original="/full.png">');
        if (u.pathname==='/private.png' && req.headers.referer!==site.origin+'/gallery') {res.writeHead(403);res.end();return true;}
        if (u.pathname==='/missing.png') {
            const fail=()=>{res.writeHead(404);res.end();};
            if (holdMissing) {holdMissing=false;releaseMissing=fail;} else fail();
            return true;
        }
        if (u.pathname==='/login.png') {send(req,res,Buffer.from('<!doctype html><title>Login</title>'),'application/octet-stream');return true;}
        if (u.pathname==='/stall.png') {res.on('close',()=>{stallClosed=true;});return true;}
        if (/^\/extra-\d+\.(png|gif)$/.test(u.pathname)) {
            send(req,res,large,u.pathname.endsWith('.gif')?'application/octet-stream':'image/png');return true;
        }
        const file={'/private.png':protectedImage,'/responsive.png':thumb,'/retina.png':large,'/placeholder.png':png(1,1),'/loaded.png':large,'/full.png':original}[u.pathname];
        if (file) {send(req,res,file,'image/png',{'Cache-Control':'no-store',Vary:'Referer'});return true;}
    });
    t.defer(site.close);
    const b=await launch({offline:true});t.defer(b.close);
    const h=await host(b,remote), page=await b.open('about:blank');
    await intercept(page,['https://*/*'],remote);
    await page.send('Page.navigate',{url:site.origin+'/gallery'});
    await check(page,'document.querySelectorAll("img").length===6 && [...document.images].every(n=>n.complete && n.naturalWidth)');
    const p=await panel(b,await b.tabId('/gallery'),remote,580);
    for (const urls of [[master,uncropped],[uncropped,master]]) {
        const best=await call(p,urls=>{
            const captures=urls.map(url=>({key:url,kind:'image',tracks:[{record:{url,size:url.includes('/c/')?5000:700}}]}));
            const [group]=SidebarImages.catalog(captures,new Map());
            return [group.tracks.length,group.tracks[0].record.url,group.tracks[0].image.width];
        },urls);
        assert.deepEqual(best,[2,uncropped,0]);
    }
    await p.eval('selectFilter("image")');
    await click(p,'rescan');await check(p,'$id("rescan").textContent===i18n.sideScanned');
    await page.eval('document.getElementById("lazy").src="/loaded.png"');
    await page.eval('new Promise(resolve=>{const img=new Image();img.onload=resolve;img.src='+JSON.stringify(twLarge)+';document.body.append(img)})');
    await call(page,urls=>Promise.all(urls.map(url=>new Promise(resolve=>{
        const img=new Image();img.onload=resolve;img.src=url;document.body.append(img);
    }))),[biliMirror,...transcodes,uncropped]);
    await check(p,'frames.get(0).items.some(i=>i.current.endsWith("loaded.png"))');
    await click(p,'rescan'); await check(p,'$id("rescan").textContent===i18n.sideScanned');
    const row=name=>'Array.from(rows.values()).find(r=>r.group.imageTitle==='+JSON.stringify(name)+')';
    const btn=(name,selector)=>p.eval(row(name)+'.node.querySelector('+JSON.stringify(selector)+').click()');
    await check(p,'$id("cards").children.length===6 && !!'+row('Protected'));
    assert.equal(await p.eval('groups.filter(g=>g.kind==="image").length'),6);
    assert.equal(await p.eval(row('Tweet')+'.group.tracks[0].record.url'),twLarge);
    assert.equal(await p.eval(row('Tweet')+'.group.tracks[0].image.width'),640);
    await check(p,row('Dynamic')+'.group.tracks.length===6');
    assert.equal(await p.eval(row('Dynamic')+'.group.originals.length'),1);
    assert.ok(transcodes.includes(await p.eval(row('Dynamic')+'.group.tracks[0].record.url')));
    for (const url of transcodes) assert.equal(await call(p,url=>SnagImageSources.variant(url).original,url),biliOrig);
    const jpg=biliOrig.replace('.png','.jpg');
    assert.equal(await call(p,url=>SnagImageSources.variant(url+'@q_80.webp').key===SnagImageSources.variant(url).key,jpg),true);
    assert.equal(await call(p,url=>SnagImageSources.variant(url+'@credit.txt').key===SnagImageSources.variant(url).key,jpg),false);
    assert.equal(await p.eval(row('Illustration')+'.group.tracks[0].record.url'),uncropped);
    assert.ok(await p.eval(row('Dynamic')+'.node.querySelector(".variant-controls").hidden'));
    await page.eval('document.getElementById("lazy").remove()');
    await check(p,row('Lazy')+'.node.querySelector(".locate").disabled && '+row('Lazy')+'.group.originals.some(url=>url.endsWith("/full.png"))');
    await p.eval(row('Protected')+'.node.scrollIntoView()');
    await check(p,row('Protected')+'.node.querySelector(".thumb img")?.naturalWidth===460');
    await btn('Protected','.toggle-details');await check(p,row('Protected')+'.node.querySelector(".details img")?.naturalWidth===460');
    assert.equal(remoteLog.filter(r=>[twOrig,pixOrig,biliOrig,biliMirrorOrig].includes(r.url)).length,0);
    assert.equal(site.log.filter(r=>['/missing.png','/login.png','/retina.png','/full.png'].includes(r.path)).length,0);
    t.check('缩略图、较大版本和滚动加载的占位图归并；浏览、扫描、打开详情均未探测原图',true);
    await btn('Protected','.image-original');
    await check(p,row('Protected')+'.node.querySelector(".details img")?.naturalWidth===460 && '+row('Protected')+'.node.querySelector(".detail-info").textContent.includes(i18n.imageUsedCapture)');
    assert.ok(site.log.some(r=>r.path==='/login.png'));
    assert.ok(await until(()=>site.log.some(r=>r.path==='/missing.png')));
    assert.ok(site.log.filter(r=>r.path==='/private.png' && r.headers.referer===site.origin+'/gallery').length>=2);
    await btn('Illustration','.toggle-details');await btn('Illustration','.image-original');
    await check(p,row('Illustration')+'.node.querySelector(".details img")?.naturalWidth===1200');
    assert.ok(await p.eval(row('Illustration')+'.node.querySelector(".details .detail-info").textContent.includes("1200 × 820")'));
    assert.ok((await b.sw.eval('chrome.declarativeNetRequest.getSessionRules()')).every(r=>!r.action.requestHeaders?.some(h=>h.header.toLowerCase()==='referer')));
    t.check('受来源保护的缩略图和详情可解码，原图预览遇 404 回退；Pixiv 仅使用页面关联的原图，临时规则已释放',true);
    const before=b.files();
    await btn('Dynamic','.download');
    assert.deepEqual(await b.download(before,12000),large);
    assert.equal(remoteLog.filter(r=>[biliOrig,biliMirrorOrig].includes(r.url)).length,1);
    refusePixiv=true;
    const beforePixiv=b.files();await btn('Illustration','.download');
    assert.deepEqual(await b.download(beforePixiv,12000),large);refusePixiv=false;
    t.check('B 站四种纯转码与两个缩放版本归并，403 回退清晰图；Pixiv 未解码先选未裁切版，原图 404 时保存其实际字节',true);
    const beforeProtected=b.files();
    holdMissing=true;
    await btn('Protected','.download');
    assert.ok(await until(()=>!!releaseMissing));
    await p.eval('SnagFolders.configure({mode:"browser",relative:"Images"})');
    await click(p,'multi');await click(p,'select-all');await click(p,'image-folder');await click(p,'save-selected');
    const protectedKey=await p.eval(row('Protected')+'.group.tracks[0].key');
    await check(h,'[...jobs.values()].filter(j=>j.key==='+JSON.stringify(protectedKey)+').length===2');
    releaseMissing();
    assert.deepEqual(await b.download([...beforeProtected,'Images'],12000),protectedImage);
    const folder=path.join(b.downloads,'Images','Art_ 01 _ Winter');
    const complete=()=>fs.existsSync(folder) && fs.readdirSync(folder).filter(f=>f.endsWith('.png')).length===6;
    if (!await until(complete,18000)) assert.fail('Browser title folder '+JSON.stringify({
        files:fs.existsSync(folder) && fs.readdirSync(folder),
        selection:await p.eval('$id("save-selected").textContent'),
        jobs:await h.eval('[...jobs.values()].map(j=>[j.title,j.state,j.error,j.result,j.counts])'),errors:[...h.errors,...p.errors]
    }));
    const contents=fs.readdirSync(folder).map(n=>fs.readFileSync(path.join(folder,n)).toString('base64')).sort();
    const expected=[original,large,original,protectedImage,large,original].map(buf=>buf.toString('base64')).sort();
    assert.deepEqual(contents,expected);
    assert.ok(remoteLog.some(r=>r.url===twOrig));
    assert.ok(site.log.some(r=>r.path==='/retina.png'));
    await p.eval('(async()=>{const handle=await (await navigator.storage.getDirectory()).getDirectoryHandle("My pictures",{create:true});await SnagFolders.configure({mode:"local",handle});})()');
    await click(p,'save-selected');
    const local=()=>call(p,async()=>{
        const {handle}=await SnagFolders.settings(),dir=await handle.getDirectoryHandle('Art_ 01 _ Winter');
        const files=[];
        for await (const entry of dir.values()) {
            const file=await entry.getFile();
            files.push(btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer()))));
        }
        return files.sort();
    });
    assert.ok(await until(async()=>JSON.stringify(await local())===JSON.stringify(expected),18000),'local title folder contents');
    t.check('X 原始尺寸、Pixiv 元数据、picture/srcset、懒加载原图与失败回退，均在两种目录按净化后的网页标题逐字节验收',true);
    await page.eval('Promise.all(["1.gif","2.png","3.png","4.png"].map(s=>new Promise(ok=>{const img=new Image();img.onload=ok;img.src="/extra-"+s;document.body.append(img)})))');
    await check(p,'$id("cards").children.length===10');
    await click(p,'select-all');
    await p.eval('(async()=>{const handle=await (await navigator.storage.getDirectory()).getDirectoryHandle("Reauthorize",{create:true});await SnagFolders.configure({mode:"local",handle});'+
        'window.grants=[];FileSystemHandle.prototype.queryPermission=async()=>"prompt";FileSystemHandle.prototype.requestPermission=async function(){'+
        'grants.push([this.name,navigator.userActivation.isActive]);return navigator.userActivation.isActive?"granted":"denied"}})()');
    async function press(selector) {
        const point=await call(p,selector=>{const n=document.querySelector(selector);n.scrollIntoView({block:'center'});const r=n.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];},selector);
        await p.click(...point);
    }
    const jobsBefore=await h.eval('jobs.size');
    await press('#save-selected');await check(p,'$id("batch-confirm").open');
    await press('#batch-confirm [value=cancel]');await check(p,'!$id("batch-confirm").open');
    assert.deepEqual(await p.eval('[selections.size,grants.length]'),[10,0]);
    assert.equal(await h.eval('jobs.size'),jobsBefore);
    await press('#save-selected');await check(p,'$id("batch-confirm").open && !navigator.userActivation.isActive');
    await press('#batch-confirm [value=save]');
    const ten=expected.concat(Array(4).fill(large.toString('base64'))).sort();
    assert.ok(await until(async()=>JSON.stringify(await local())===JSON.stringify(ten),18000),'all ten files in reauthorized title folder');
    assert.deepEqual(await p.eval('grants'),[['Reauthorize',true]]);
    await check(p,'groups.some(g=>g.tracks[0].record.url.endsWith("/extra-1.gif") && g.tracks[0].image.format==="PNG")');
    t.check('10 张图取消后保留勾选且没有申请权限或建任务；等待原手势过期后确认，凭新点击授权一次并逐字节写入标题目录，文件头纠正了 GIF 后缀',true);
    assert.ok((await b.sw.eval('chrome.declarativeNetRequest.getSessionRules()')).every(r=>!r.action.requestHeaders?.some(h=>h.header.toLowerCase()==='referer')));
    assert.deepEqual(h.errors,[]);assert.deepEqual(p.errors,[]);
    await b.sw.eval('chrome.storage.sync.set({Regex:[{regex:"/blocked[.]png",type:"i",state:true,blackList:true}]})');
    await check(b.sw,'G.Regex.some(r=>r.state && r.blackList && r.regex.test("/blocked.png"))');
    await page.eval('document.querySelector("a").href="/blocked.png"');
    await check(p,row('Protected')+'.group.originals[0].endsWith("/blocked.png")');
    await btn('Protected','.image-original');
    await check(p,row('Protected')+'.node.querySelector(".detail-info").textContent.includes(i18n.imageUsedCapture)');
    assert.ok(!site.log.some(r=>r.path==='/blocked.png'));
    await page.eval('document.querySelector("a").href="/stall.png"');
    await check(p,row('Protected')+'.group.originals[0].endsWith("/stall.png")');
    await btn('Protected','.image-original');
    assert.ok(await until(()=>site.log.some(r=>r.path==='/stall.png')));
    const rule=()=>b.sw.eval('chrome.declarativeNetRequest.getSessionRules().then(r=>r.find(r=>r.condition.urlFilter?.includes("/stall.png")))');
    const active=await rule(); assert.ok(active);
    assert.deepEqual(active.condition.tabIds,[-1]);assert.deepEqual(active.condition.initiatorDomains,[b.extId]);
    await p.close();
    assert.ok(await until(async()=>stallClosed && !await rule(),8000),'closing sidebar cancels the request and removes its exact-URL rule');
    t.check('候选地址遵守用户黑名单，伪装成图片的登录页自动回退，关闭侧栏会取消挂起的请求并移除规则',true);
    const revoked = await call(h,async url => {
        const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle('Revoked',{create:true});
        const batch = crypto.randomUUID();
        const request = {imageBatch:batch,batchTitle:'Revoked folder',destination:{handle},sourceUrl:url,
            items:[{key:'photo',title:'Photo',file:{url,kind:'image',ext:'png'}}]};
        const permission = SnagFolders.permission;
        SnagFolders.permission = async () => false;
        try { await Promise.all([startImageBatch(request),startImageBatch(request)]); }
        finally { SnagFolders.permission = permission; }
        const children = [...jobs.values()].filter(j=>j.imageBatch === batch);
        const [job] = children;
        const result = [children.length,job.error,job.retryStored];
        await command({op:'imageBatchRetry',id:batch,keys:[job.id],browserFallback:true});
        await command({op:'cancel',id:job.id});
        return [...result,(await ImageBatchRetries.rows(batch)).length];
    },site.origin+'/stall.png');
    assert.deepEqual(revoked,[1,'mediaFolderAccess',true,0]);
    t.check('确认消息重复送达只创建一份；目录授权已撤回时可重试，取消重试后删除保存的请求',true);
});
