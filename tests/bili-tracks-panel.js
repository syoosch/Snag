'use strict';

const assert = require('node:assert/strict');
const {launch,fixture,intercept,test,until} = require('./lib/harness');
const {call,click,check,input,json,panel} = require('./lib/bili-batch');

test('B 站字幕与弹幕选择、窄宽侧栏和分 P 切换',async t=>{
    const b = await launch({offline:true}); t.defer(b.close);
    const page = await b.open('about:blank'), picture = fixture('youtube-picture.m4s');
    const pages = [1,2].map(page=>({page,part:'P'+page,cid:73100+page,duration:12}));
    const video = {bvid:'BV1Caption',aid:812340,cid:pages[0].cid,title:'城市漫步 · 午后的海岸线',pages};
    function playback(cid) {
        const url = id=>'https://cdn.bilivideo.com/video/'+cid+'-1-'+id+'.m4s';
        const track = (id,file,codecs,bandwidth)=>({id,width:1920,height:1080,codecs,bandwidth,frameRate:30,baseUrl:url(file)});
        return {code:0,data:{accept_quality:[112,80],accept_description:['1080P 高码率','1080P 高清'],dash:{duration:12,
            video:[track(112,100027,'av01',2500000),track(112,30112,'avc1',4700000),track(80,30080,'avc1',1200000)],
            audio:[{id:30280,codecs:'mp4a.40.2',bandwidth:192000,baseUrl:url(30280)}]}}};
    }
    await intercept(page,['https://*/*'],u=>{
        if (u.hostname==='cdn.bilivideo.com') return ['video/mp4',picture];
        const current = pages[Number(u.searchParams.get('p') || 1)-1];
        return ['text/html; charset=utf-8','<!doctype html><title>Local video</title><script>window.__INITIAL_STATE__='+
            JSON.stringify({videoData:video})+';window.__playinfo__='+JSON.stringify(playback(current.cid))+
            '</script><div id="bilibili-player"><video muted src="data:video/mp4;base64,'+picture.toString('base64')+'"></video></div>'];
    });
    const visit = part=>page.send('Page.navigate',{url:'https://www.bilibili.com/video/'+video.bvid+'?p='+part});
    await visit(1); await check(page,'document.querySelector("video")?.videoHeight===1080');
    const p = await panel(b,await b.tabId(video.bvid),u=>{
        if (u.hostname==='cdn.bilivideo.com') return ['video/mp4',picture];
        return u.pathname.endsWith('/view') ? json({code:0,data:video}) : json(playback(u.searchParams.get('cid')));
    });
    await check(p,'currentVideo?.cid==="73101" && document.querySelector("#cards .track-options:not([hidden])")');
    await p.eval('window.trackButton=()=>document.querySelector("#cards .track-options:not([hidden])");'+
        'window.normalCommand=mediaCommand;window.testSubtitles=async()=>[];mediaCommand=(op,args)=>op==="subtitles" ? testSubtitles(args) : normalCommand(op,args)');
    await p.send('Emulation.setDeviceMetricsOverride',{width:382,height:902,mobile:false,deviceScaleFactor:1.25});
    await check(p,'document.querySelector("#cards .encoding-current").textContent==="AV1" && document.querySelector("#cards .quality-tier").offsetWidth');
    // Real pointer events catch an invisible select covering the controls below it.
    for (const expanded of [true,false]) {
        const point = await call(p,()=>{
            const rect=trackButton().parentElement.querySelector('.toggle-details').getBoundingClientRect();
            return [rect.left+rect.width/2,rect.top+rect.height/2];
        });
        await p.click(...point);
        assert.deepEqual(await call(p,()=>{
            const card=trackButton().closest('article');
            return [!card.querySelector('.details').hidden,card.querySelector('.toggle-details').ariaExpanded,
                !!card.querySelector('select:open')];
        }),[expanded,String(expanded),false]);
    }
    t.check('AV1 高码率卡片点击详情可展开和收起，不会打开编码菜单',true);
    const key = async (key,code)=>{
        const event = {key,code:key===' ' ? 'Space' : key,windowsVirtualKeyCode:code};
        for (const type of ['rawKeyDown','keyUp']) await p.send('Input.dispatchKeyEvent',{...event,type});
    };
    const open = ()=>p.eval('trackButton().focus();trackButton().click()');
    const allHidden = '!$id("tracks-all").getClientRects().length';
    const checkLanguages = async count=>assert.deepEqual(await p.eval(
        '[$id("tracks-languages").querySelectorAll("input:checked").length,$id("tracks-all").checked,'+
        '$id("tracks-all").indeterminate,$id("tracks-apply").disabled,$id("tracks-comments").checked]'),
        [count,count===2,count===1,count===0,true]);
    await open();
    await check(p,'document.activeElement===$id("tracks-comments")');
    assert.equal(await p.eval('getComputedStyle(document.activeElement).outlineStyle'),'none');
    assert.ok(await p.eval('!$id("tracks-hint") && '+allHidden));
    await key(' ',32); await key('Tab',9);
    await check(p,'$id("tracks-comments").checked && document.activeElement===$id("tracks-ass")');
    await key('Tab',9);
    await check(p,'document.activeElement===$id("tracks-subtitles") && getComputedStyle(document.activeElement.nextElementSibling).textDecorationLine.includes("underline")');
    await key('Escape',27);
    await check(p,'!$id("tracks-dialog").open && document.activeElement===trackButton() && !trackButton().hasAttribute("data-active")');
    t.check('空格、Tab 与 Esc 可用，取消不应用草稿并恢复焦点',true);
    await open(); await click(p,'tracks-subtitles');
    await check(p,'$id("tracks-notice").textContent===i18n.biliTrackEmpty && !$id("tracks-apply").disabled');
    assert.ok(await p.eval(allHidden));
    await p.eval('window.testSubtitles=async()=>{throw new Error(i18n.mediaSubtitleLogin)}');
    await click(p,'tracks-refresh');
    await check(p,'$id("tracks-notice").textContent===i18n.mediaSubtitleLogin && !$id("tracks-subtitles").checked');
    await click(p,'tracks-comments'); await click(p,'tracks-apply');
    await check(p,'trackButton().hasAttribute("data-active") && document.querySelector("#cards .file-format").textContent==="MKV"');
    t.check('未登录或没有字幕时仍可勾选弹幕，预计格式显示 MKV',true);
    await p.eval('window.testSubtitles=async()=>[{id:"1",lang:"zh-CN",title:"简体中文"}]');
    await open(); await click(p,'tracks-subtitles');
    await check(p,'$id("tracks-languages").querySelector("input")?.checked && '+allHidden);
    await click(p,'tracks-cancel');
    await p.eval('window.testSubtitles=async()=>[{id:"1",lang:"zh-CN",title:"简体中文"},{id:"2",lang:"en",title:"English"}]');
    for (const [width,theme] of [[320,'light'],[580,'dark']]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:630,mobile:false,deviceScaleFactor:1});
        await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
        await check(p,'document.documentElement.scrollWidth<=innerWidth && trackButton().getBoundingClientRect().width>=28');
        const coords = await p.eval('Array.from(trackButton().parentElement.children,n=>n.getBoundingClientRect().top)');
        assert.ok(Math.max(...coords)-Math.min(...coords)<5,JSON.stringify(coords));
        const blocked = await call(p,()=>{
            const buttons=trackButton().parentElement.querySelectorAll(':scope > button, .download, summary');
            return [...buttons].filter(button=>{
                const r=button.getBoundingClientRect();
                return [4,r.height/2,r.height-4].some(y=>!button.contains(document.elementFromPoint(r.left+r.width/2,r.top+y)));
            }).map(button=>button.className || button.tagName);
        });
        assert.deepEqual(blocked,[],'action row click targets at '+width+'px');
        await p.eval('trackButton().parentElement.querySelector(".download-modes summary").click()');
        await check(p,'trackButton().parentElement.querySelector(".download-modes[open] .menu")?.getBoundingClientRect().right<=document.documentElement.clientWidth');
        await p.eval('trackButton().parentElement.querySelector(".download-modes").open=false');
        await open();
        if (!await p.eval('$id("tracks-subtitles").checked')) await click(p,'tracks-subtitles');
        await check(p,'$id("tracks-languages").children.length===2');
        const saves = await p.eval(`[$id("tracks-ass"),...$id("tracks-languages").querySelectorAll("button")].map(b=>[
            b.textContent.trim(), b.querySelector("use").getAttribute("href"), b.querySelector("svg").getBoundingClientRect().left,
            b.offsetWidth, b.offsetHeight, getComputedStyle(b).fontSize])`);
        assert.deepEqual(saves.map(s=>s[0]),['ASS','SRT','SRT']);
        assert.equal(saves[0][1],'img/interface.svg#download');
        for (const s of saves.slice(1)) assert.deepEqual(s.slice(1),saves[0].slice(1));
        assert.ok(await p.eval('$id("tracks-ass").getAttribute("aria-label").includes(i18n.mediaDanmakuOnly) && $id("tracks-ass").title===i18n.mediaDanmakuOnlyTip'));
        await check(p,'$id("tracks-dialog").scrollWidth<=$id("tracks-dialog").clientWidth && $id("tracks-apply").getBoundingClientRect().bottom<=innerHeight');
        assert.ok(await p.eval('$id("tracks-all").getClientRects().length'));
        await checkLanguages(1);
        await p.eval('$id("tracks-all").focus()'); await key(' ',32);
        await checkLanguages(2);
        await click(p,'tracks-all'); await checkLanguages(0);
        await p.eval('$id("tracks-languages").querySelector("input").click()');
        await checkLanguages(1);
        await p.eval('$id("tracks-languages").querySelector("input").click()');
        assert.equal(await p.eval('$id("tracks-apply").disabled'),true);
        await p.eval('$id("tracks-languages").querySelector("input").click()');
        await click(p,'tracks-apply');
    }
    t.check('窄栏、宽栏、浅色和深色下卡片操作保持一行，未选语言不能误提交',true);
    await open(); await check(p,'$id("tracks-all").indeterminate');
    await click(p,'tracks-all'); await click(p,'tracks-refresh');
    await check(p,'$id("tracks-languages").children.length===2'); await checkLanguages(2);
    await click(p,'tracks-cancel'); await open();
    await check(p,'$id("tracks-languages").children.length===2'); await checkLanguages(1);
    await click(p,'tracks-cancel');
    t.check('多语言全选与单项联动，刷新保留草稿，取消后恢复已应用的语言和弹幕',true);
    const clip=async()=>{
        await p.eval('trackButton().closest(".resource").querySelector(".open-clip").click()');
        await check(p,'$id("clip-dialog").open && !$id("clip-tracks").hidden');
        await input(p,'clip-start','5.34');
    };
    for (const [width,theme] of [[320,'dark'],[580,'light']]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:630,mobile:false,deviceScaleFactor:1});
        await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
        await clip();
        assert.ok(await p.eval('$id("clip-format").hidden && !$id("clip-save").disabled'));
        await click(p,'clip-subtitles');
        await check(p,'$id("clip-languages").children.length===2 && !$id("clip-format").hidden');
        await click(p,'clip-all'); await click(p,'clip-all');
        assert.ok(await p.eval('$id("clip-save").disabled && !$id("clip-notice").hidden'));
        for (const mode of ['audio','video']) {
            await input(p,'clip-mode',mode,'change');
            assert.ok(await p.eval('$id("clip-tracks").hidden && !$id("clip-save").disabled'));
        }
        await input(p,'clip-mode','full','change');
        assert.ok(await p.eval('!$id("clip-tracks").hidden && $id("clip-save").disabled'));
        await click(p,'clip-all'); await click(p,'clip-comments');
        await check(p,'!$id("clip-save").disabled && $id("clip-dialog").scrollWidth<=$id("clip-dialog").clientWidth');
        await click(p,'clip-cancel');
    }
    await open(); await check(p,'$id("tracks-languages").children.length===2'); await checkLanguages(1);
    await click(p,'tracks-cancel');
    t.check('片段设置与整片互不影响，窄宽侧栏下切换输出模式不误用隐藏的轨道选项',true);
    await p.eval('window.testSubtitles=()=>new Promise(resolve=>window.replyLater=resolve)');
    await open(); await check(p,'!!window.replyLater');
    assert.ok(await p.eval(allHidden));
    await visit(2);
    await check(p,'currentVideo?.cid==="73102" && !$id("tracks-dialog").open && !!trackButton()');
    await p.eval('window.replyLater([{id:"5",lang:"en",title:"Previous"}])');
    await open();
    assert.equal(await p.eval('$id("tracks-comments").checked || $id("tracks-subtitles").checked || !!$id("tracks-languages").children.length'),false);
    assert.ok(await p.eval(allHidden+' && !$id("tracks-all").checked && !$id("tracks-all").indeterminate'));
    await click(p,'tracks-cancel');
    assert.ok(await until(()=>p.eval('!trackButton().hasAttribute("data-active")')));
    assert.deepEqual(p.errors,[]);
    t.check('切 P 时关闭面板并清空设置，迟到的上一集语言列表不会覆盖新集',true);
    await p.eval('window.replyLater=null');
    await clip(); await click(p,'clip-subtitles'); await check(p,'!!window.replyLater && $id("clip-save").disabled');
    await visit(1);
    await check(p,'currentVideo?.cid==="73101" && !$id("clip-dialog").open && !!trackButton()');
    await p.eval('window.replyLater([{id:"5",lang:"en",title:"Previous"}])');
    await clip(); assert.ok(await p.eval('!$id("clip-subtitles").checked && !$id("clip-languages").children.length'));
    await click(p,'clip-cancel');
    await visit(2); await check(p,'currentVideo?.cid==="73102" && !!trackButton()');
    t.check('片段选字幕尚未返回时换集，关闭旧窗口并忽略上一集的结果',true);

    for (const [prefix,show] of [['clip',clip],['tracks',open]]) {
        await show();
        // Autoplay changed the player, without navigating or replacing the video element.
        await page.eval('window.player={getVideoInfo:()=>({cid:73101,p:1})};true');
        await p.eval('say()');
        await click(p,prefix+'-subtitles');
        await check(p,'!$id("'+prefix+'-dialog").open');
        const status=await p.eval('$id("status").textContent');
        t.check(prefix+' 查询字幕时发现播放器已换集，关闭后仍提示重新选择',status===await p.eval('i18n.mediaDanmakuChanged'),{status});
        await page.eval('delete window.player');
        await p.eval('resolveVideo(true)');
        await check(p,'currentVideo?.cid==="73102" && !!trackButton()');
    }
    await clip();
    await p.eval(`say();window.originalReader=readBiliPlayer;
        readBiliPlayer=()=>new Promise(resolve=>{readBiliPlayer=originalReader;window.replyPlayer=resolve});
        $id("clip-subtitles").click()`);
    await click(p,'clip-cancel');
    await open();
    await p.eval('replyPlayer({page:sourcePageUrl,liveCid:"73101"})');
    t.check('取消后迟到的换集结果不关闭新弹窗，也不误报',await p.eval('$id("tracks-dialog").open && !$id("status").textContent'));
    await click(p,'tracks-cancel');
    await check(p,'currentVideo?.cid==="73102" && !!trackButton()');

    await p.eval('window.previews=[];window.testSubtitles=async ({request})=>{'+
        'previews.push(request.batchItem.cid);return [{id:"12",lang:"zh-CN",title:"简体中文"},{id:"13",lang:"en",title:"English"}]}');
    await click(p,'bili-entry');
    await check(p,'$id("bili-rows").children.length===2');
    assert.equal(await p.eval('getComputedStyle($id("bili-back")).outlineStyle'),'none');
    t.check('选集返回按钮和弹幕复选框无外框，键盘聚焦时标出文字',true);
    await click(p,'bili-all'); await click(p,'bili-adjust');
    assert.ok(await p.eval('!$id("bili-comments").checked && !$id("bili-subtitles").checked'));
    await click(p,'bili-comments'); await click(p,'bili-subtitles');
    await check(p,'!$id("bili-choose-languages").hidden && $id("bili-formats").textContent.includes("MKV")');
    assert.deepEqual(await p.eval('previews'),[]);
    await click(p,'bili-choose-languages');
    await check(p,'$id("bili-language-list").children.length===2');
    assert.deepEqual(await p.eval('previews'),['73101']);
    for (const [width,theme] of [[320,'light'],[580,'dark']]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:720,mobile:false,deviceScaleFactor:1});
        await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
        await check(p,'$id("bili-policy").scrollWidth<=$id("bili-policy").clientWidth && $id("bili-start").getBoundingClientRect().bottom<=innerHeight');
        await click(p,'bili-languages-all');
        assert.ok(await p.eval('$id("bili-start").disabled && !$id("bili-language-required").hidden && $id("bili-comments").checked'));
        await p.eval('$id("bili-language-list").querySelector("input").click()');
        assert.ok(await p.eval('!$id("bili-start").disabled && $id("bili-languages-all").indeterminate'));
        await click(p,'bili-languages-all');
        assert.ok(await p.eval('$id("bili-language-list").querySelectorAll("input:checked").length===2'));
    }
    await click(p,'bili-languages-all');
    await input(p,'bili-mode','audio','change');
    await check(p,'$id("bili-tracks").hidden');
    await input(p,'bili-mode','full','change');
    await check(p,'!$id("bili-tracks").hidden && !$id("bili-subtitles").checked && $id("bili-comments").checked');
    await click(p,'bili-subtitles'); await click(p,'bili-choose-languages');
    await check(p,'!$id("bili-language-refresh").disabled && !$id("bili-language-options").hidden');
    await p.eval('window.testSubtitles=()=>new Promise(resolve=>window.replyBatch=resolve);$id("bili-language-refresh").click()');
    await check(p,'!!window.replyBatch');
    await click(p,'bili-subtitles');
    await check(p,'$id("bili-language-options").hidden');
    await p.eval('window.replyBatch([{id:"23",lang:"fr",title:"Late"}])');
    assert.equal(await p.eval('$id("bili-language-list").children.length'),0);
    assert.deepEqual(p.errors,[]);
    t.check('批量设置按需预览参考集，清空、半选和全选互不影响弹幕，关闭后忽略迟到的回复',true);
    await p.eval('window.testSubtitles=async()=>[{id:"12",lang:"zh-CN",title:"简体中文"},{id:"13",lang:"en",title:"English"}]');
    await click(p,'bili-subtitles'); await click(p,'bili-choose-languages');
    await check(p,'$id("bili-language-list").children.length===2');
    await p.eval('$id("bili-language-list").querySelector("input").click()');
    await check(p,'chrome.storage.local.get("biliBatchPolicy").then(({biliBatchPolicy:o})=>o.comments && o.subtitles && o.languages.join?.()==="en")');
    await p.send('Page.reload');
    await check(p,'!$id("bili-entry").hidden && $id("bili-comments").checked && $id("bili-subtitles").checked');
    await click(p,'bili-entry'); await click(p,'bili-adjust');
    await check(p,'$id("bili-rows").children.length===2');
    const saved = await p.eval('(()=>{let sent;mediaCommand=(op,args)=>{if(op==="batchStart")sent=args.request.policy};'+
        '$id("bili-all").click();return $id("bili-start").onclick().then(()=>sent)})()');
    assert.equal(saved.mode,'mkv'); assert.equal(saved.comments,true); assert.deepEqual(saved.subtitles,['en']);
    await click(p,'bili-comments'); await click(p,'bili-subtitles');
    await check(p,'chrome.storage.local.get("biliBatchPolicy").then(({biliBatchPolicy:o})=>!o.comments && !o.subtitles)');
    await p.send('Page.reload');
    await check(p,'!$id("bili-entry").hidden && !$id("bili-comments").checked && !$id("bili-subtitles").checked');
    assert.deepEqual(p.errors,[]);
    t.check('重新加载后恢复上次勾选的弹幕和英文字幕，手动关闭后也会记住',true);
});
