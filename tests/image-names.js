'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,serve,send,html,test,until} = require('./lib/harness');
const {call,check,click,panel} = require('./lib/bili-batch');
const {png} = require('./lib/images');

test('图片标题与浏览器、原图和自选目录的实际保存文件名',async t => {
    const b = await launch({offline:true});
    t.defer(b.close);
    const page = await b.open('about:blank');
    const jpeg = Buffer.from(await page.eval(`(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 320; canvas.height = 220;
        return canvas.toDataURL('image/jpeg').split(',')[1];
    })()`),'base64');
    const thumb = png(300,200,22), original = png(600,400,44);
    const avatar = png(140,120,33);
    const smallGif = Buffer.from('47494638396120001800800000000000ffffff2c00000000010001000002024401003b','hex');
    const first = '/media/HY1K921acAAXDTW?format=jpg&name=orig';
    const second = '/media/WM8AZ6?format=jpg&name=orig';
    const markup = '<script>document.title="Harbour album"</script><style>img{width:145px}</style>' +
        '<img src="'+first+'" alt="图像"><img src="'+second+'" alt="Image">' +
        '<img src="/Harbour%20map.png" alt="A detailed description of the ferry routes">' +
        '<img src="/captured-31.png" alt="A detailed description of the boats">' +
        '<img src="/image?size=2" alt="Image 02" aria-label="Moored boats">' +
        '<figure><img src="/download" alt="图像" title="照片 3"><figcaption>Early ferry</figcaption></figure>' +
        '<img src="/photos/" alt="图片 2"><img id="inline" src="data:image/png;base64,'+thumb.toString('base64')+'" alt="GIF 2" title="Painted buoys">' +
        '<img src="/proof-thumb.png" alt="Image" data-original="/original-request.png">' +
        '<img src="/chart-thumb.png" alt="Image" data-original="/chart-request.png">' +
        '<img src="/captions/Break%2Fwater.png" alt="Image"><img src="/dock%ZZ.png" alt="Image">' +
        '<img src="/original-cover.jpg" alt="Image"><img src="/a-100.png" alt="User avatar"><img src="/b-23.gif" alt="Tide animation">' +
        '<img id="tide" src="/image?name=thumb" alt="First tide" data-original="/file?name=full">';
    const site = await serve((req,res,url) => {
        if (url.pathname === '/gallery') return html(res,markup);
        if (url.pathname === '/untitled') return html(res,'<script>document.title="Image"</script><img alt="图像" src="/original">');
        if (url.pathname.startsWith('/media/')) {send(req,res,jpeg,'image/jpeg');return true;}
        if (url.pathname === '/image' && url.searchParams.get('name')==='thumb') {send(req,res,jpeg,'image/jpeg');return true;}
        if (url.pathname === '/file') {send(req,res,original,'image/png');return true;}
        if (url.pathname === '/a-100.png') {send(req,res,avatar,'image/png');return true;}
        if (url.pathname === '/b-23.gif') {send(req,res,smallGif,'image/gif');return true;}
        const redirect = {'/original-request.png':'/prints/plate-final.png','/chart-request.png':'/exports/master-99.png'}[url.pathname];
        if (redirect) {res.writeHead(302,{Location:redirect});res.end();return true;}
        const headers = {};
        if (url.pathname === '/captured-31.png')
            headers['Content-Disposition'] = "inline; filename=\"fallback.png\"; filename*=UTF-8''Port%20%C3%89tude.png";
        if (url.pathname === '/exports/master-99.png')
            headers['Content-Disposition'] = 'inline; filename="Chart master.png"';
        if (url.pathname.endsWith('.png') || ['/image','/download','/original','/photos/','/original-cover.jpg'].includes(url.pathname)) {
            send(req,res,url.pathname.startsWith('/prints/') || url.pathname.startsWith('/exports/') ? original : thumb,'image/png',headers);
            return true;
        }
    });
    t.defer(site.close);
    await page.send('Page.navigate',{url:site.origin+'/gallery'});
    await check(page,'document.images.length===16 && [...document.images].every(i=>i.naturalWidth)');
    const p = await panel(b,await b.tabId('/gallery'));
    await p.eval('selectFilter("image")');
    const row = url => '[...rows.values()].find(r=>r.group.tracks.some(t=>t.record.url==='+JSON.stringify(site.origin+url)+'))';
    const caption = url => row(url)+'?.node.querySelector("h3").textContent';
    async function titleIs(url,name) {
        const found = await until(()=>p.eval(caption(url)).then(value=>value===name),4500);
        assert.ok(found, url+' expected '+name+', got '+await p.eval(caption(url)));
    }
    async function press(url,selector) {
        const button = row(url)+'.node.querySelector('+JSON.stringify(selector)+')';
        await check(p,button+' && !'+button+'.disabled');
        await p.eval(button+'.click()');
    }
    async function expectFile(name,bytes) {
        const fullPath = path.join(b.downloads,name);
        assert.ok(await until(()=>fs.existsSync(fullPath) && fs.readFileSync(fullPath).equals(bytes),11000),
            'expected '+name+'; downloads: '+b.files().join(', '));
    }
    const titles = new Map([
        [first,'HY1K921acAAXDTW.jpg'],[second,'WM8AZ6.jpg'],['/Harbour%20map.png','Harbour map.png'],
        ['/captured-31.png','Port Étude.png'],['/image?size=2','Moored boats.png'],['/download','Early ferry.png'],
        ['/photos/','Harbour album.png'],['/captions/Break%2Fwater.png','Break_water.png'],
        ['/dock%ZZ.png','dock_ZZ.png'],['/original-cover.jpg','original-cover.png']
    ]);
    for (const [url,name] of titles) await titleIs(url,name);
    await press(first,'.thumb');
    await check(p,'$id("image-viewer").open && $id("viewer-title").textContent==="HY1K921acAAXDTW.jpg"');
    t.check('卡片与大图显示 X 式图片编号；原始路径、安全解码和响应文件名优先，通用路径回退说明或页标题',true);
    await check(p,'$id("viewer-image").naturalWidth===320 && !renderTimer');
    await call(p,async()=>chrome.storage.sync.set({TitleName:true,downFileName:'Gallery-${fileName}.${ext}'}));
    await titleIs(first,'Gallery-HY1K921acAAXDTW.jpg');
    await check(p,'$id("viewer-title").textContent==="Gallery-HY1K921acAAXDTW.jpg"');
    await call(p,async()=>chrome.storage.sync.set({downFileName:'Summer-${fileName}.${ext}'}));
    await titleIs(first,'Summer-HY1K921acAAXDTW.jpg');
    await check(p,'$id("viewer-title").textContent==="Summer-HY1K921acAAXDTW.jpg"');
    await p.eval('chrome.storage.sync.set({TitleName:false})');
    await titleIs(first,'HY1K921acAAXDTW.jpg');
    await check(p,'$id("viewer-title").textContent==="HY1K921acAAXDTW.jpg"');
    await click(p,'viewer-close');
    t.check('在侧栏和大图空闲时开启、编辑、关闭模板，无需点击或重新打开即可更新标题',true);
    await check(p,'groups.some(g=>g.tracks[0].record.url.endsWith("/a-100.png") && g.noise)');
    await check(p,'[...$id("cards").querySelectorAll("h3")].some(n=>n.textContent==="b-23.gif")');
    t.check('路径不含用途提示时，原始 alt 仍可区分应折叠的头像与主列表中带说明的小 GIF',true);

    for (const [url,name] of titles) {
        await press(url,'.download');
        await expectFile(name,url.startsWith('/media/') ? jpeg : thumb);
    }
    assert.ok(await call(p,async url=>(await chrome.downloads.search({url})).some(d=>d.state==='complete'),site.origin+first));
    t.check('浏览器直接保存与所见标题一致，英文和中文占位词均被跳过，filename* 优先于普通 filename',true);

    for (const [url,name] of [['/proof-thumb.png','plate-final.png'],['/chart-thumb.png','Chart master.png']]) {
        await press(url,'.download');
        await expectFile(name,original);
        await titleIs(url,name);
    }
    t.check('自动升级只按真正保存的原图响应命名，重定向后的路径和服务器指定名会更新卡片标题',true);

    await click(p,'pick');
    const coords = await page.eval(`(() => {
        const img = document.getElementById('inline');
        img.scrollIntoView({block:'center'}); const r = img.getBoundingClientRect();
        return [r.left+r.width/2,r.top+r.height/2];
    })()`);
    await page.click(...coords);
    await check(p,'!$id("selection-tools").hidden && document.querySelector("#cards h3")?.textContent==="Painted buoys.png"');
    await p.eval('document.querySelector("#cards .download").click()');
    await expectFile('Painted buoys.png',thumb);
    t.check('网页点选内联图片跳过带序号的 alt 占位词，并使用 title 与真实格式保存',true);

    await p.eval('selectFilter("image"); SnagFolders.configure({mode:"browser",relative:"Batch"})');
    await click(p,'multi');
    for (const url of [first,'/chart-thumb.png']) await press(url,'.check');
    await click(p,'save-selected');
    await expectFile('Batch/HY1K921acAAXDTW.jpg',jpeg);
    await expectFile('Batch/Chart master.png',original);
    t.check('同一张图片在单图与默认目录批量下载时得到相同文件名和字节',true);

    await p.eval(`(async()=>{
        const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle('Saved pictures',{create:true});
        await SnagFolders.configure({mode:'local',handle,relative:''});
    })()`);
    async function expectLocal(name,bytes) {
        const expected = bytes.toString('base64');
        const actual = () => call(p,async name=>{
            const {handle} = await SnagFolders.settings();
            const file = await (await handle.getFileHandle(name)).getFile();
            return btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())));
        },name);
        assert.ok(await until(async()=>(await actual())===expected,11000),'missing local image '+name);
    }
    await click(p,'save-selected');
    await expectLocal('HY1K921acAAXDTW.jpg',jpeg);
    await expectLocal('Chart master.png',original);
    await click(p,'multi');
    await press('/image?size=2','.download');
    await expectLocal('Moored boats.png',thumb);
    t.check('真实目录句柄的批量和单图托管保存均沿用相同的文件名和内容',true);

    const tide = '/image?name=thumb';
    await titleIs(tide,'First tide.jpg');
    await press(tide,'.download');
    await expectLocal('First tide.png',original);
    await titleIs(tide,'First tide.png');
    await press(tide,'.thumb');
    await check(p,'$id("viewer-title").textContent==="First tide.png"');
    await page.eval('document.getElementById("tide").alt="Evening crossing"');
    await titleIs(tide,'Evening crossing.png');
    await check(p,'$id("viewer-title").textContent==="Evening crossing.png"');
    await click(p,'viewer-close');
    await press(tide,'.download');
    await expectLocal('Evening crossing.png',original);
    await expectLocal('First tide.png',original);
    t.check('匿名原图按真实 PNG 格式命名，页面改说明后卡片、大图与再次保存同步，旧成品保留',true);

    await call(p,async()=>chrome.storage.sync.set({TitleName:true,downFileName:'Album draft.${ext}'}));
    await check(p,'G.TitleName && G.downFileName.startsWith("Album draft")');
    await press('/chart-thumb.png','.download');
    await expectLocal('Album draft.png',original);
    await p.eval('SnagFolders.configure({mode:"browser",relative:"Template"})');
    await press(first,'.download');
    await expectFile('Template/Album draft.jpg',jpeg);
    t.check('开启自定义模板后，浏览器直存与托管原图都采用模板文件名',true);

    await p.eval('SnagFolders.configure({mode:"browser",relative:""})');
    await call(p,async()=>chrome.storage.sync.set({downFileName:'albums/${fileName}.${ext}'}));
    await check(p,'G.downFileName.startsWith("albums/")');
    await press(first,'.download');
    await expectFile('albums/HY1K921acAAXDTW.jpg',jpeg);
    t.check('从浏览器下载根目录直存时，命名模板可继续写入指定的相对子文件夹',true);

    await p.eval('chrome.storage.sync.set({TitleName:false})');
    await check(p,'!G.TitleName');
    await page.send('Page.navigate',{url:site.origin+'/untitled'});
    await check(p,'sourcePageUrl.endsWith("/untitled") && !loading');
    await p.eval('selectFilter("image")');
    const fallback = await p.eval('i18n.sideImages+".png"');
    await titleIs('/original',fallback);
    await press('/original','.download');
    await expectFile(fallback,thumb);
    t.check('网址、元素说明和网页标题全是占位词时，使用通用图片名与正确后缀',true);
    assert.deepEqual(p.errors,[]);
});
