'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,fixture,intercept,test} = require('./lib/harness');
const {call,click,check,panel,host} = require('./lib/bili-batch');
const {png} = require('./lib/images');

test('X 动图识别、命名和本机 GIF 转换',async t=>{
    const mid = 'Demo_A-1', second = 'Demo_B-2', post = '2190000000000000123';
    const src = id => 'https://video.twimg.com/tweet_video/'+id+'.mp4?tag=12';
    const regular = 'https://video.twimg.com/ext_tw_video/123/pu/vid/320x180/demo.mp4';
    const file = fixture('video.mp4'), portrait = fixture('portrait.mp4');
    let broken = false;
    const video = (url,label) => '<video src="'+url+'" aria-label="'+label+'" preload="auto" loop muted playsinline></video>';
    const remote = url => {
        if (url.host === 'x.com') return ['text/html; charset=utf-8','<!doctype html><title>Timeline</title>'+
            '<article data-testid="tweet"><a role="link" href="/snag_test/status/'+post+'"><time>Now</time></a>'+
            video(src(mid),'嵌入式视频')+video(src(second),'嵌入式视频')+'</article>'+
            video(src('Other'),'Embedded video')+video(regular,'Normal video')];
        if (url.href === src(second)) return ['video/mp4',portrait];
        if (url.href === src('Blob60')) return ['video/mp4',fixture('quality-1080p60.mp4')];
        if (url.host === 'pbs.twimg.com') return ['image/png',png(160,90,23)];
        if (url.href === src('Other') && broken) return ['video/mp4',Buffer.from('invalid mp4')];
        if (url.host === 'video.twimg.com') return ['video/mp4',file];
        return ['text/plain','missing',404];
    };
    const b = await launch({offline:true}); t.defer(b.close);
    const h = await host(b,remote), page = await b.open('about:blank');
    await intercept(page,['https://*/*'],remote);
    await page.send('Page.navigate',{url:'https://x.com/home'});
    await check(page,'document.querySelectorAll("video").length===4 && [...document.querySelectorAll("video")].every(v=>v.videoWidth)');
    const p = await panel(b,await b.tabId('x.com/home'),remote);
    await p.eval('selectFilter("video");window.rowFor=url=>[...rows.values()].find(r=>r.node.isConnected && r.group.tracks.some(t=>t.record.url===url))');
    const row = url => 'rowFor('+JSON.stringify(url)+')';
    const node = (url,selector) => row(url)+'.node.querySelector('+JSON.stringify(selector)+')';
    const tap = (url,selector) => p.eval(node(url,selector)+'.click()');
    const first = src(mid), other = src('Other'), name = id => '@snag_test_'+post+'_'+id;
    await click(p,'rescan');
    await check(p,'$id("rescan").textContent===i18n.sideScanned && visible.length===4');
    for (const [url,expected] of [[first,name(mid)],[src(second),name(second)],[other,'X_GIF_Other'],[regular,'Normal video']]) {
        assert.equal(await p.eval(node(url,'h3')+'.textContent'),expected);
        assert.equal(await p.eval(node(url,'.download')+'.textContent===i18n.mediaDownloadGif'),url!==regular);
        assert.equal(await p.eval(node(url,'[data-mode="audio"]')+'.hidden'),url!==regular);
    }
    assert.ok(await p.eval(node(first,'.file-format')+'.textContent==="GIF" && '+node(first,'.size-label')+'.textContent===i18n.mediaMp4Size'));
    await page.eval('document.querySelector("article a").href="/new_post/status/5188"');
    await check(p,node(first,'h3')+'.textContent==="@new_post_5188_'+mid+'"');
    await call(page,id=>document.querySelector('article a').href='/snag_test/status/'+id,post);
    await check(p,node(first,'h3')+'.textContent==='+JSON.stringify(name(mid)));
    assert.ok(await call(p,urls=>urls.every(url=>!SnagFormat.xGifId(url)),[
        regular,first.replace('video.twimg.com','video.twimg.com.example.org'),first.replace('tweet_video','amplify_video'),
        first.replace('tweet_video','tweet_video_thumb'),first.replace('.mp4','.gif'),first.replace('https://','https://user@'),
        'https://example.org/path?url='+first
    ]));
    assert.ok(await call(h,url=>{
        try { validateRequest({mode:'gif',files:[{url,kind:'video'}]}); } catch { return true; }
        return false;
    },regular));
    t.check('同帖两张动图和无归属动图独立命名，排除普通循环视频、相似域名及缩略图',true);

    const menu = node(first,'.download-modes');
    const key = async (key,code) => {
        const options = {key,code:key===' ' ? 'Space' : key,windowsVirtualKeyCode:code};
        await p.send('Input.dispatchKeyEvent',{...options,type:'rawKeyDown'});
        await p.send('Input.dispatchKeyEvent',{...options,type:'keyUp'});
    };
    for (const width of [320,580]) for (const theme of ['light','dark']) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:width===320 ? 420 : 720,deviceScaleFactor:1,mobile:false});
        await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
        await p.eval(menu+'.scrollIntoView({block:innerWidth===320 ? "end" : "center"});'+menu+'.querySelector("summary").focus({preventScroll:true})');
        await key(' ',32); await check(p,menu+'.open');
        await check(p,'(()=>{const box='+menu+'.querySelector(".menu"),r=box.getBoundingClientRect();return !box.getAnimations().length && r.top>=0 && r.bottom<=innerHeight})()');
        await key('Tab',9);
        assert.ok(await p.eval('document.activeElement.dataset.mode==="full" && document.activeElement.textContent===i18n.mediaOriginalMp4'));
        assert.ok(await p.eval('[...'+row(first)+'.node.querySelectorAll(".download,.menu button,.menu,.file-format,.size-label")].filter(el=>el.getClientRects().length).every(el=>{const r=el.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && el.scrollWidth<=el.clientWidth+1})'));
        await key('Escape',27); await check(p,'!'+menu+'.open && document.activeElement.matches(".download-modes summary")');
    }
    t.check('宽窄侧栏的深浅主题、空格展开、Tab 选中原 MP4、Esc 关闭并返回焦点',true);
    await tap(first,'.toggle-details');
    await check(p,node(first,'.detail-preview video')+'?.loop');
    await tap(first,'.toggle-details');
    await tap(first,'summary'); await tap(first,'.open-clip');
    assert.ok(await p.eval('$id("clip-dialog").open && $id("clip-mode-label").hidden && $id("clip-mode").value==="video"'));
    await click(p,'clip-cancel');

    async function saved(url,selector,filename) {
        const before = b.files();
        await tap(url,selector);
        const saved = await b.download(before,12000);
        assert.ok(saved,JSON.stringify(await h.eval('jobViews()')));
        assert.ok(b.files().includes(filename),JSON.stringify(b.files()));
        return saved;
    }
    const gif = await saved(first,'.download',name(mid)+'.gif');
    assert.equal(gif.subarray(0,6).toString(),'GIF89a');
    assert.ok(gif.includes(Buffer.from('NETSCAPE2.0\x03\x01\x00\x00\x00','latin1')));
    const decoded = await call(p,async encoded=>{
        const decoder = new ImageDecoder({type:'image/gif',data:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))});
        await decoder.tracks.ready;
        const {frameCount,repetitionCount} = decoder.tracks.selectedTrack;
        let duration=0,changed=false,first;
        const canvas = new OffscreenCanvas(32,18), ctx = canvas.getContext('2d',{willReadFrequently:true});
        for (let i=0; i<frameCount; i++) {
            const {image} = await decoder.decode({frameIndex:i});
            duration += image.duration;
            ctx.drawImage(image,0,0,32,18);
            const pixels = ctx.getImageData(0,0,32,18).data;
            first ||= pixels;
            if (pixels.some((value,j)=>value!==first[j])) changed=true;
            image.close();
        }
        decoder.close();
        return {frameCount,duration,changed,loops:repetitionCount===Infinity};
    },gif.toString('base64'));
    assert.deepEqual(decoded,{frameCount:40,duration:4000000,changed:true,loops:true});
    assert.equal(gif.readUInt16LE(6),320); assert.equal(gif.readUInt16LE(8),180);
    await check(p,node(first,'.file-size span')+'.textContent===bytes('+gif.length+') && '+node(first,'.size-label')+'.textContent===i18n.sideCardSize');
    await tap(first,'summary');
    assert.deepEqual(await saved(first,'[data-mode="full"]',name(mid)+'.mp4'),file);
    assert.deepEqual(await saved(regular,'.download','Normal video.mp4'),file);
    t.check('解码实际 GIF，核对画面变化、无限循环、分辨率、40 帧和 4 秒时长，原 MP4 与普通视频逐字节相同',true);

    await p.eval('SnagFolders.configure({mode:"browser",relative:"Animations"})');
    await click(p,'multi');
    for (const url of [first,src(second)]) await tap(url,'.check');
    await click(p,'save-selected');
    const fromBatch = id => path.join(b.downloads,'Animations',name(id)+'.gif');
    await check(h,'jobViews().filter(j=>j.mode==="gif" && j.state==="done").length===3');
    assert.deepEqual(fs.readFileSync(fromBatch(mid)),gif);
    const vertical = fs.readFileSync(fromBatch(second));
    assert.equal(vertical.readUInt16LE(6),360); assert.equal(vertical.readUInt16LE(8),640);
    await click(p,'multi');
    t.check('多选默认保存两张同帖动图，文件不重名，竖图保留原始尺寸',true);
    broken=true;
    const before = b.files();
    await tap(other,'.download');
    await check(h,'jobViews().some(j=>j.mode==="gif" && j.error==="mediaGifFailed")');
    await check(h,'root.keys().next().then(r=>r.done)');
    assert.deepEqual(b.files(),before);
    t.check('损坏的 MP4 不产生假 GIF，保存成功与转换失败后临时目录均为空',true);
    broken=false;
    await call(page,async url=>{
        const quote=document.createElement('article');
        quote.innerHTML='<a href="/quoted/status/9182"><time>Earlier</time></a><video aria-label="嵌入式视频" poster="https://pbs.twimg.com/tweet_video_thumb/Blob60.jpg?name=small" muted preload="auto"></video>';
        document.querySelector('article').append(quote);
        quote.querySelector('video').src=URL.createObjectURL(await (await fetch(url)).blob());
    },src('Blob60'));
    await check(page,'document.querySelector("article article video")?.videoWidth===1920');
    await click(p,'rescan');
    const blob = src('Blob60');
    await check(p,row(blob)+'?.group.point?.current.startsWith("blob:") && '+node(blob,'h3')+'.textContent==="@quoted_9182_Blob60"');
    await call(p,async ()=>{
        const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('Files',{create:true});
        await SnagFolders.configure({mode:'local',handle:folder});
        G.TitleName=true; G.downFileName='test-${title}.${ext}';
    });
    await tap(blob,'.download');
    await check(h,'jobViews().some(j=>j.mode==="gif" && j.title.startsWith("test-") && j.state==="done")');
    const frames=await call(p,async()=>{
        const {handle}=await SnagFolders.settings();
        const result=await (await handle.getFileHandle('test-@quoted_9182_Blob60.gif')).getFile();
        const decoder=new ImageDecoder({type:'image/gif',data:await result.arrayBuffer()});
        await decoder.tracks.ready;
        const {frameCount}=decoder.tracks.selectedTrack;
        let duration=0;
        for(let i=0;i<frameCount;i++) {
            const {image}=await decoder.decode({frameIndex:i});
            duration+=image.duration;
            image.close();
        }
        decoder.close();
        return {frameCount,duration};
    });
    assert.equal(frames.frameCount,15);
    assert.ok(Math.abs(frames.duration-500000)<=10000);
    t.check('临时播放地址按封面编号匹配已抓取的 MP4，引用帖独立命名，模板和自选目录生效，60 fps 样片循环时长误差不超过 10 毫秒',true);
    await p.eval('navigator.locks.request("snag-local-codec",()=>new Promise(r=>window.releaseGif=r));true');
    await check(p,'!!window.releaseGif');
    await tap(first,'.download');
    await check(h,'jobViews().some(j=>j.mode==="gif" && j.state==="processing")');
    await check(p,'mediaJobs.some(j=>j.state==="processing" && transferLabel(j)===i18n.mediaConvertingGif)');
    await p.eval('mediaCommand("cancel",{id:mediaJobs.find(j=>j.state==="processing").id})');
    await p.eval('releaseGif()');
    await check(h,'root.keys().next().then(r=>r.done)');
    assert.deepEqual(await call(p,async()=>{
        const {handle}=await SnagFolders.settings(), names=[];
        for await (const name of handle.keys()) names.push(name);
        return names;
    }),['test-@quoted_9182_Blob60.gif']);
    t.check('取消等待本机转换的动图会清理临时输入，保留已有文件',true);
});
