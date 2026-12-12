'use strict';

const assert = require('node:assert/strict');
const {launch,serve,send,html,fixture,test,until} = require('./lib/harness');
const {panel,check,call,click,input} = require('./lib/bili-batch');

async function key(panel,key,code) {
    const options = {key,code:key,windowsVirtualKeyCode:code};
    await panel.send('Input.dispatchKeyEvent',{...options,type:key==='Enter' ? 'keyDown' : 'rawKeyDown',text:key==='Enter' ? '\r' : ''});
    await panel.send('Input.dispatchKeyEvent',{...options,type:'keyUp'});
}
function wav(seconds) {
    const samples = 8000*seconds, data = Buffer.alloc(44+samples,128);
    data.write('RIFF'); data.writeUInt32LE(data.length-8,4); data.write('WAVEfmt ',8);
    data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(1,22);
    data.writeUInt32LE(8000,24); data.writeUInt32LE(8000,28); data.writeUInt16LE(1,32);
    data.writeUInt16LE(8,34); data.write('data',36); data.writeUInt32LE(samples,40);
    return data;
}
test('截取片段菜单、区间校验及网页取时',async t=>{
    const audio = wav(90), master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=32000\n';
    const list = '#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n/part.ts\n';
    const site = await serve((req,res,u)=>{
        if (u.pathname==='/demo') return html(res,'<audio src="/ambient.wav" controls preload="auto"></audio>'+
            '<audio src="/vod-audio.m3u8" preload="none"></audio>'+
            '<video controls preload="auto" title="Film"><source src="/main.mp4" label="HD"><source src="/alt.mp4" label="Alternate"></video>'+
            '<video controls title="Pending"></video>');
        if (u.pathname==='/ambient.wav') { send(req,res,audio,'audio/wav'); return true; }
        if (['/main.mp4','/alt.mp4'].includes(u.pathname)) { send(req,res,fixture('video.mp4'),'video/mp4'); return true; }
        if (['/unmeasured.mp3','/station.mp3'].includes(u.pathname)) {
            const radio = u.pathname==='/station.mp3' ? {'icy-name':'Local loopback station'} : {};
            res.writeHead(200,{'Content-Type':'audio/mpeg','Transfer-Encoding':'chunked',...radio}); res.write(audio); res.end(); return true;
        }
        if (u.pathname.endsWith('.m3u8')) {
            const vod=u.pathname.includes('vod'), text=u.pathname.includes('master') ? master+(vod ? 'vod-leaf.m3u8' : 'live-leaf.m3u8') : list+(vod ? '#EXT-X-ENDLIST\n':'');
            send(req,res,Buffer.from(text),'application/vnd.apple.mpegurl'); return true;
        }
    });
    t.defer(site.close);
    const b=await launch(); t.defer(b.close);
    const page=await b.open(site.origin+'/demo');
    await check(page,'document.querySelector("audio").duration===90 && document.querySelector("video").videoWidth>0');
    await page.eval('Promise.all(["/vod-master.m3u8","/live-master.m3u8","/vod-audio.m3u8","/unmeasured.mp3","/station.mp3"].map(url=>fetch(url).then(r=>r.arrayBuffer())))');
    const p=await panel(b,await b.tabId('/demo'),null,280);
    await p.eval('globalThis.clipRow = suffix => [...rows.values()].find(row=>row.node.isConnected && row.group.tracks.some(t=>t.record.url.endsWith(suffix)))');
    await p.eval('selectFilter("audio")');
    const audioRow='clipRow("/ambient.wav").node';
    await check(p,'clipRow("/ambient.wav")?.group.point?.loaded');
    assert.equal(await p.eval('$id("clip-dialog").open'),false);
    assert.equal(await p.eval(audioRow+'.querySelector(".download-modes").hidden'),false);
    await check(p,'clipRow("/unmeasured.mp3") && !clipRow("/unmeasured.mp3").node.querySelector(".open-clip").hidden');
    await check(p,'clipRow("/station.mp3") && clipRow("/station.mp3").node.querySelector(".download-modes").hidden');
    await check(p,'clipRow("/vod-audio.m3u8")?.group.kind==="audio" && !clipRow("/vod-audio.m3u8").node.querySelector(".download-modes").hidden');
    await p.eval(audioRow+'.querySelector("summary").focus()');
    await key(p,'Enter',13);
    await check(p,audioRow+'.querySelector(".download-modes").open');
    await key(p,'Tab',9);
    assert.ok(await p.eval('document.activeElement.matches(".open-clip")'));
    await key(p,'Enter',13);
    await check(p,'$id("clip-dialog").open && document.activeElement.id==="clip-start"');
    const locale=await p.eval('chrome.i18n.getUILanguage()');
    assert.equal(await p.eval('$id("clip-heading").textContent'),/^zh[-_](CN|Hans)/i.test(locale) ? '截取片段' : 'Save a clip');
    assert.equal(await p.eval('$id("clip-mode-label").hidden && $id("clip-save").disabled'),true);
    for (const [from,to,error] of [['-1','','mediaClipTimeFormat'],['1:61','','mediaClipTimeFormat'],['4','4','mediaClipOrder'],
        ['0','91','mediaClipOutside'],['','90','mediaClipNoTrim'],['0','','mediaClipNoTrim']]) {
        await input(p,'clip-start',from); await input(p,'clip-end',to);
        assert.ok(await call(p,key=>$id('clip-save').disabled && $id('clip-error').textContent===i18n(key),error),from+' / '+to);
    }
    for (const [from,to,start,end] of [['','01:23',0,83],['83','',83,null],['1:02:15.125','1:03:00',3735.125,3780]]) {
        assert.deepEqual(await call(p,(s,e)=>MediaClip.range(s,e).clip,from,to),{start,end});
    }
    assert.equal(await p.eval('MediaClip.marker({start:3735.125,end:null})'),'[1-02-15.125_end]');
    assert.equal(await p.eval('MediaClip.range("","3.016",3.016667).error'),'mediaClipNoTrim');
    t.check('独立音频与无响应长度的媒体文件均有菜单，支持单边区间、小数、时分秒与输入错误提示',true);
    const mark = async (side,position,expected)=>{
        await call(page,time=>new Promise(resolve=>{
            const node=document.querySelector('audio');
            node.addEventListener('seeked',()=>resolve(true),{once:true}); node.currentTime=time;
        }),position);
        await call(p,side=>document.querySelector('.clip-current[data-field="'+side+'"]').click(),side);
        await check(p,'$id("clip-'+side+'").value==='+JSON.stringify(expected));
    };
    await mark('start',2.375,'00:02.375');
    await mark('end',7.125,'00:07.125');
    assert.ok(await p.eval('!$id("clip-save").disabled'));
    await key(p,'Escape',27);
    await check(p,'!$id("clip-dialog").open && document.activeElement.matches(".download-modes summary")');
    t.check('起止分别读取当前已关联的网页播放器时间，Esc 恢复到菜单按钮',true);

    await p.eval('selectFilter("video")');
    const openMenu=async suffix=>{
        await check(p,'!!clipRow('+JSON.stringify(suffix)+')');
        await call(p,suffix=>clipRow(suffix).node.querySelector('summary').click(),suffix);
    };
    // These manifests were captured through fetch and have no associated player.
    await openMenu('/vod-master.m3u8');
    await check(p,'!clipRow("/vod-master.m3u8").node.querySelector(".open-clip").hidden');
    await p.eval('clipRow("/vod-master.m3u8").node.querySelector(".open-clip").click()');
    assert.ok(await p.eval('$id("clip-dialog").open && document.querySelector(".clip-current").hidden && $id("clip-end").placeholder==="00:03"'));
    await click(p,'clip-cancel');
    await openMenu('/live-master.m3u8');
    assert.ok(await until(()=>site.log.some(req=>req.path==='/live-leaf.m3u8')),JSON.stringify(site.log.map(r=>r.path))+
        ' '+await p.eval('clipRow("/live-master.m3u8").node.querySelector(".download-modes").outerHTML'));
    assert.ok(await p.eval('clipRow("/live-master.m3u8").node.querySelector(".open-clip").hidden'));
    t.check('独立 HLS 主清单按选定分支探测，点播提供入口、直播隐藏入口',true);

    const videoRow='clipRow("/main.mp4").node';
    await check(p,'!!clipRow("/main.mp4")');
    await p.eval('(()=>{const row=clipRow("/main.mp4"),track=row.group.tracks.find(t=>t.record.url.endsWith("/alt.mp4"));choices.set(row.group.key,track.key);updateRow(row,row.group)})()');
    await openMenu('/main.mp4');
    const menu=videoRow+'.querySelector(".download-modes .menu")';
    await p.eval(menu+'.scrollIntoView({block:"center"})');
    await check(p,'!'+menu+'.getAnimations().length');
    const points=await call(p,()=>Array.from(clipRow('/main.mp4').node.querySelectorAll('.download-modes .menu button'),button=>{
        const {x,y,width,height}=button.getBoundingClientRect();
        return {x:x+width/2,y:y+height/2};
    }));
    assert.equal(points.length,3);
    let first;
    for (const [i,point] of points.entries()) {
        await p.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
        await check(p,menu+'.children['+i+'].matches(":hover") && !'+menu+'.getAnimations({subtree:true}).length');
        const style=await call(p,()=>{
            const {borderRadius,backgroundColor,width,height}=getComputedStyle(clipRow('/main.mp4').node.querySelector('.download-modes button:hover'));
            return {borderRadius,backgroundColor,width,height};
        });
        assert.ok(parseFloat(style.borderRadius)>0);
        if (first) assert.deepEqual(style,first);
        else first=style;
    }
    await p.click(points[2].x,points[2].y);
    assert.ok(await p.eval('$id("clip-dialog").open && !$id("clip-mode-label").hidden && $id("clip-error").hidden'));
    assert.deepEqual(await p.eval('Array.from(document.querySelectorAll("#clip-dialog p:not([hidden])"),n=>n.id)'),['clip-source']);
    assert.ok(await p.eval('["clip-start","clip-end"].every(id=>$id(id).getAttribute("aria-describedby")==="clip-error")'));
    t.check('三个下载选项悬停时的圆角、背景和尺寸一致，点击截取片段可打开对话框',true);
    await input(p,'clip-end','0.1'); await input(p,'clip-mode','video','change');
    for (const width of [280,320,460]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:600,deviceScaleFactor:1,mobile:false});
        for (const theme of ['light','dark']) {
            await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
            assert.ok(await p.eval('(()=>{const dialog=$id("clip-dialog"),box=dialog.getBoundingClientRect();return box.left>=0 && box.right<=innerWidth && box.bottom<=innerHeight && dialog.scrollWidth<=dialog.clientWidth+1 && [...dialog.querySelectorAll("button,input,select")].filter(n=>n.getClientRects().length).every(n=>{const r=n.getBoundingClientRect();return r.left>=box.left && r.right<=box.right})})()'),width+' '+theme);
        }
    }
    await p.eval('globalThis.clipSubmissions=[];startMedia=async (group,mode,_retry,_dest,_previous,clip)=>clipSubmissions.push([choice(group).record.url,mode,clip])');
    await click(p,'clip-save');
    assert.deepEqual(await p.eval('clipSubmissions'),[[site.origin+'/alt.mp4','video',{start:0,end:0.1}]]);
    const disabledModes=await p.eval('(()=>{const row=clipRow("/main.mp4"), g=row.group, track={...choice(g),separate:true};'+
        'ClipPanel.open({...row,group:{...g,tracks:[track]}});return [...$id("clip-mode").options].map(o=>o.disabled)})()');
    assert.deepEqual(disabledModes,[true,true,false]);
    await click(p,'clip-cancel');
    const track={record:{url:'https://example.test/stream',ext:'mp4'}};
    for (const group of [{kind:'video',rawSegment:true},{kind:'audio',point:{live:true}},
        {kind:'video',playerOnly:true},{kind:'image'},{kind:'other'},{kind:'video',point:{objectStream:true}}])
        assert.equal(await call(p,(g,t)=>ClipPanel.available(g,t),group,track),false);
    assert.deepEqual(p.errors,[]);
    t.check(locale+' 保留手选版本与输出模式，排除分片及播放器占位，280/320/460 像素深浅色布局均容纳全部控件',true);
});
