'use strict';

const assert = require('node:assert/strict');
const { launch, serve, send, html, fixture, test, until } = require('./lib/harness');
const { png } = require('./lib/images');

test('本地网页抓取与保存', async (t) => {
    const image = png(320,240,91);
    const site = await serve((req, res, url) => {
        if (url.pathname === '/watch') {
            return html(res, '<video controls src="/video.mp4"></video>');
        }
        if (url.pathname === '/media/number-013') {
            send(req,res,image,'image/png',{'Content-Disposition':'inline; filename="Art &amp; 013.jpg"'});
            return true;
        }
        if (url.pathname === '/misleading.jpg') {
            send(req,res,Buffer.from('%PDF-1.4\n%%EOF'),'application/pdf',{'Content-Disposition':'inline; filename="server.pdf"'});
            return true;
        }
        if (url.pathname === '/playlist') {
            const manifest = '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n';
            send(req, res, Buffer.from(manifest), 'application/vnd.apple.mpegurl');
            return true;
        }
        if (url.pathname === '/tracks.mpd') {
            const list = '<SegmentTemplate duration="1" timescale="1" media="$RepresentationID$-$Number$.m4s" initialization="$RepresentationID$-init.m4s"/>';
            const video = '<AdaptationSet mimeType="video/mp4">' + list + '<Representation id="picture" codecs="avc1.42E01E" width="640" height="360" frameRate="30" bandwidth="180000"/></AdaptationSet>';
            const audio = ['en','fr'].map(lang => '<AdaptationSet lang="' + lang + '" mimeType="audio/mp4">' + list +
                '<Representation id="sound-' + lang + '" codecs="mp4a.40.2" bandwidth="64000"/></AdaptationSet>').join('');
            send(req,res,Buffer.from('<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT2S" minBufferTime="PT1S"><Period>' + video + audio + '</Period></MPD>'),'application/dash+xml');
            return true;
        }
        return false;
    });
    t.defer(site.close);

    const browser = await launch();
    t.defer(browser.close);
    const page = await browser.open(site.origin + '/watch');
    await page.eval("fetch('/playlist').then(response => response.text())");
    const tabId = await browser.tabId('/watch');
    assert.ok(tabId, '找不到测试标签页');

    const popup = await browser.open(browser.url('popup.html?tabId=' + tabId));
    const ready = await until(() => popup.eval(`(() => {
        const names = Array.from(document.querySelectorAll('#mediaList .name'), el => el.textContent);
        return names.includes('video.mp4') && names.includes('playlist');
    })()`));
    assert.ok(ready, '资源列表没有同时显示 MP4 和没有扩展名的 HLS 清单');
    const before = browser.files();
    await popup.eval(`Array.from(document.querySelectorAll('#mediaList .panel'))
        .find(row => row.querySelector('.name').textContent === 'video.mp4')
        .querySelector('.download').click()`);
    const saved = await browser.download(before);
    assert.ok(saved, '点下载后没有生成文件');
    t.check('从列表保存的 MP4 与测试视频逐字节一致', saved.equals(fixture('video.mp4')));
    await page.eval(`(async () => { const img=new Image(); img.src='/media/number-013'; await img.decode(); return true; })()`);
    const imageName = 'Art &amp; 013.png';
    const titleText = (session,selector) => session.eval(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}),n=>n.textContent)`);
    assert.ok(await until(async ()=>(await titleText(popup,'#mediaList .name')).includes(imageName)));
    const preview = await browser.open(browser.url('preview.html?tabId='+tabId));
    assert.ok(await until(async ()=>(await titleText(preview,'.file-name')).includes(imageName)));
    const prior = browser.files();
    await preview.eval(`Array.from(document.querySelectorAll('.file-item')).find(n=>n.querySelector('.file-name').textContent===${JSON.stringify(imageName)}).querySelector('.download').click()`);
    assert.deepEqual(await browser.download(prior),image);
    assert.ok(browser.files().includes(imageName));
    t.check('经典列表和预览页按响应头显示图片名，预览下载保留字面 &amp; 及正确 PNG 扩展名',true);
    // Observe the original filename submitted by automatic capture before Chromium applies its own MIME corrections.
    await browser.sw.eval(`G.featAutoDownTabId.add(${tabId});
        const saveOriginal = chrome.downloads.download;
        chrome.downloads.download = (options,...args) => {
            if (options.url.endsWith('/misleading.jpg')) globalThis.autoPdfName=options.filename;
            return saveOriginal(options,...args);
        };`);
    try {
        await page.eval("fetch('/misleading.jpg').then(r=>r.arrayBuffer()).then(()=>true)");
        const submitted = await until(()=>browser.sw.eval('globalThis.autoPdfName'));
        assert.equal(submitted?.split('/').pop(),'misleading.jpg');
        assert.ok(await until(async ()=>(await titleText(popup,'#mediaList .name')).includes('misleading.jpg')));
        assert.ok(await until(async ()=>(await titleText(preview,'.file-name')).includes('misleading.jpg')));
        assert.equal(await popup.eval(`[...allData.get(true).values()].find(r=>r.url.endsWith('/misleading.jpg')).downFileName`),'misleading.jpg');
    } finally {
        await browser.sw.eval(`chrome.downloads.download=saveOriginal; G.featAutoDownTabId.delete(${tabId})`);
        await preview.close();
    }
    t.check('网址以 JPG 结尾但响应为 PDF 时，自动下载与经典列表及预览页都沿用原文件命名',true);
    await page.eval(`localStorage.setItem('CatCatchCatch_selector','title');
        window.beforeCaptureToString = Function.prototype.toString;
        window.beforeCaptureHTML = Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML').set`);
    await browser.sw.eval(`chrome.scripting.executeScript({target:{tabId:${tabId}},world:"MAIN",files:["catch-script/i18n.js","catch-script/panel.js","catch-script/catch.js"]})`);
    assert.ok(await page.eval("localStorage.getItem('snagCapture_selector') === 'title' && window.beforeCaptureToString === Function.prototype.toString && window.beforeCaptureHTML === Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML').set"));
    t.check('缓存捕获沿用旧设置，网页自带的文本和 HTML 行为保持正常',true);
    const sidebar = await browser.open(browser.url('sidebar.html?tabId='+tabId));
    assert.ok(await until(()=>sidebar.eval('typeof tabId==="number" && !loading && !$id("help").hidden')));
    await sidebar.eval("$id('help').open=true");
    assert.deepEqual(await sidebar.eval("Array.from($id('help').querySelectorAll('button'),b=>b.dataset.script)"),['search.js','catch.js']);
    assert.equal(await sidebar.eval("$id('help').querySelector('p,small')===null"),true);
    await sidebar.eval("document.querySelector('[data-script=\"catch.js\"]').click()");
    assert.ok(await until(()=>page.eval('window.beforeCaptureToString===undefined && !!window.SnagI18n')));
    await page.send('Page.bringToFront');
    const controls = () => browser.sw.eval(`chrome.scripting.executeScript({target:{tabId:${tabId}},func:()=>{
        const shadow = Array.from(document.documentElement.children,e=>chrome.dom.openOrClosedShadowRoot(e)).find(r=>r?.getElementById("SnagCapture"));
        if (!shadow) return [];
        return ["autoDown","ffmpeg"].map(id=>{
            const input=shadow.getElementById(id), rect=input.getBoundingClientRect(), label=input.parentElement.getBoundingClientRect();
            return {visible:label.left>=0 && label.right<=innerWidth && label.bottom<=innerHeight && label.height>0 && label.height<48,
                text:input.parentElement.textContent,x:rect.x+rect.width/2,y:rect.y+rect.height/2};
        });
    }}).then(([frame])=>frame.result)`);
    for (const width of [320,1100]) {
        await page.send('Emulation.setDeviceMetricsOverride',{width,height:680,deviceScaleFactor:1,mobile:false});
        const fields = await controls();
        assert.equal(fields.length,2);
        assert.ok(fields.every(f=>f.visible),'Capture controls fit at '+width+'px: '+JSON.stringify(fields));
        assert.ok(fields[1].text.includes('FFmpeg'));
    }
    for (const {x,y} of await controls()) await page.click(x,y);
    assert.ok(await page.eval('["autoDown","ffmpeg"].every(k=>localStorage.getItem("snagCapture_"+k)==="checked")'));
    t.check('从侧栏开启缓存捕捉后，原网页浮窗在窄宽窗口均可见，两个复选框可直接点击生效',true);
    const captureState = () => browser.sw.eval(`chrome.scripting.executeScript({target:{tabId:${tabId}},func:()=>{
        const root=Array.from(document.documentElement.children,n=>chrome.dom.openOrClosedShadowRoot(n)).find(r=>r?.getElementById("SnagCapture"));
        const panel=root.getElementById('SnagCapture'), toggle=panel.querySelector('.panel-toggle'), box=panel.getBoundingClientRect();
        const expanded=toggle.getAttribute('aria-expanded')==='true', width=document.documentElement.clientWidth, height=document.documentElement.clientHeight;
        const buttons=expanded ? [toggle,...panel.querySelectorAll('#download,#clean,#hide,#close')] : [toggle];
        const points={}, reachable=buttons.every(button=>{
            const r=button.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
            points[button.id || 'toggle']=[x,y];
            return r.width>0 && r.height>0 && button.contains(root.elementFromPoint(x,y));
        });
        return {expanded,hidden:root.getElementById('snag').hidden,focused:root.activeElement===toggle,points,reachable,
            left:box.left,top:box.top,right:width-box.right,bottom:height-box.bottom,width,height};
    }}).then(([result])=>result.result)`);
    await page.click(...(await captureState()).points.hide);
    const folded = await captureState();
    assert.ok(!folded.expanded && folded.hidden && folded.focused);
    await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',text:' ',windowsVirtualKeyCode:32});
    await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    const opened = await captureState();
    assert.ok(opened.expanded && !opened.hidden && opened.focused);
    t.check('收起网页浮窗后焦点留在 Snag 按钮，可用空格重新展开',true);
    async function dragTo(right,bottom) {
        const state = await captureState(), [x,y] = state.points.toggle;
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
        await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
        const target = {x:right ? state.width-1 : 1,y:bottom ? state.height-1 : 1};
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+(right ? 5 : -5),y:y+(bottom ? 5 : -5),button:'left',buttons:1});
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...target,button:'left',buttons:1});
        await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',...target,button:'left',buttons:0,clickCount:1});
        const after = await captureState();
        assert.equal(after.expanded,state.expanded,'drag must not activate the toggle');
        assert.ok(Math.abs(right ? after.right : after.left)<=1 && Math.abs(bottom ? after.bottom : after.top)<=1,JSON.stringify(after));
        return after;
    }
    function inView(state) {
        assert.ok(state.reachable && Math.min(state.left,state.top,state.right,state.bottom)>=-1,JSON.stringify(state));
    }
    for (const [right,bottom] of [[true,true],[true,false],[false,true],[false,false]]) {
        await page.click(...(await captureState()).points.hide);
        const closed = await dragTo(right,bottom);
        inView(closed);
        await page.click(...closed.points.toggle);
        const expanded = await captureState();
        assert.ok(expanded.expanded && expanded.points.close && expanded.points.hide);
        inView(expanded);
        inView(await dragTo(!right,!bottom));
    }
    await page.send('Emulation.setDeviceMetricsOverride',{width:320,height:600,mobile:false,deviceScaleFactor:1});
    inView(await captureState());
    t.check('收起和展开时均可拖到四角，重新展开或缩小视口后面板及隐藏、关闭等按钮可直接点击',true);
    for (const [file,selector] of [['recorder.js','#snagRecorderContent'],['webrtc.js','#snagWebRTC'],['recorder2.js','#snagRecorder2']]) {
        await browser.sw.eval(`(async()=>{const file=${JSON.stringify(file)}, script=G.scriptList.get(file);
            await chrome.scripting.executeScript({target:{tabId:${tabId}},world:script.world,files:[...script.file,'catch-script/'+file]});
        })()`);
        const geometry = await browser.sw.eval(`chrome.scripting.executeScript({target:{tabId:${tabId}},args:[${JSON.stringify(selector)}],func:selector=>{
            const root=Array.from(document.documentElement.children,n=>chrome.dom.openOrClosedShadowRoot(n)).find(r=>r?.querySelector(selector));
            const button=root.querySelector('.panel-toggle,#snagRecorderStart'), rect=button.getBoundingClientRect();
            const crop=root.querySelector('#snagRecorderinnerCropArea'), video=document.querySelector('video');
            return {native:button.matches('button'),reachable:rect.left>=0 && rect.right<=innerWidth && rect.height>=24,
                fitsVideo:!crop || Math.abs(crop.offsetHeight-video.clientHeight)<=1 && Math.abs(crop.offsetWidth-video.clientWidth)<=1};
        }}).then(([frame])=>frame.result)`);
        assert.deepEqual(geometry,{native:true,reachable:true,fitsVideo:true},file);
    }
    t.check('三种录制浮窗使用可聚焦的按钮，录屏框的实际裁切尺寸与样片一致',true);
    const dash = await browser.open(browser.url('mpd.html?url=' + encodeURIComponent(site.origin + '/tracks.mpd')));
    assert.ok(await until(() => dash.eval("document.querySelector('#mpdAudioLists')?.options.length === 2")));
    const links = await dash.eval(`[...document.querySelector('#mpdAudioLists').options].map(option => {
        $('#mpdAudioLists').val(option.value).trigger('change');
        return $('#media_file').val();
    })`);
    assert.ok(links.some(value => value.includes('sound-en-1.m4s')) && links.some(value => value.includes('sound-fr-1.m4s')));
    await dash.eval("$('#audioToM3u8').click(); true");
    const selected = links.at(-1).includes('sound-fr-') ? 'sound-fr-init.m4s' : 'sound-en-init.m4s';
    assert.ok(await until(() => dash.eval('m3u8Content.includes(' + JSON.stringify(selected) + ')')));
    t.check('DASH 解析器按所选音轨列出分片并生成对应清单',true);
});
