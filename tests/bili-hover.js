'use strict';

const assert = require('node:assert/strict');
const {launch,fixture,intercept,test,until} = require('./lib/harness');
const {panel,call} = require('./lib/bili-batch');

const movie = fixture('video.mp4').toString('base64');
const part = {bvid:'BV1Hover1',cid:918274,title:'正片',duration:4};
const watch = 'https://www.bilibili.com/video/'+part.bvid;
const videoUrl = quality => 'https://cdn.bilivideo.com/video/'+part.cid+'-1-'+quality+'.m4s';
const playback = {data:{dash:{duration:4,video:[
    {baseUrl:videoUrl(30080),id:80,height:1080,codecs:'avc1',bandwidth:1300000},
    {baseUrl:videoUrl(30032),id:32,height:480,codecs:'avc1',bandwidth:380000}
],audio:[{baseUrl:videoUrl(30280),codecs:'mp4a.40.2'}]}}};
const listings = ['https://www.bilibili.com/','https://search.bilibili.com/all?keyword=sample',
    'https://www.bilibili.com/v/douga/','https://t.bilibili.com/','https://space.bilibili.com/42/dynamic'];

function pageHtml(isWatch,unmarked) {
    const main = isWatch ? '<script>window.__INITIAL_STATE__='+JSON.stringify({videoData:part})+';</script>'+
        '<script>window.__playinfo__='+JSON.stringify(playback)+';</script>'+
        '<div id="bilibili-player"><div class="bpx-player-video-wrap"><video muted controls aria-label="正片"></video></div></div>' : '';
    // The card and its player are earlier in DOM order than the main player. The link and
    // the preview wrapper are siblings, as in cover cards that use an overlay for navigation.
    return '<!doctype html><meta charset="utf-8"><style>body{margin:0}#card,video{width:180px;height:100px}#card{position:relative}'+
        '#card .bpx-player-video-wrap{position:absolute;inset:0}</style>'+
        '<div id="card" class="'+(unmarked ? '' : isWatch ? 'video-page-card-small' : 'bili-video-card')+'"><a href="/video/BV1Another">封面</a>'+
        '<div class="bpx-player-video-wrap"></div></div>'+main+
        '<script>const media=URL.createObjectURL(new Blob([Uint8Array.from(atob("'+movie+'"),c=>c.charCodeAt(0))],{type:"video/mp4"}));'+
        'const main=document.querySelector("#bilibili-player video");if(main)main.src=media;'+
        'card.onmouseenter=()=>{let v=card.querySelector("video");if(!v){v=document.createElement("video");v.muted=true;v.loop=true;'+
        'card.lastElementChild.append(v);v.src=media}v.setAttribute("aria-label","封面播放");v.play()};'+
        'card.onmouseleave=()=>{const v=card.querySelector("video");if(v){v.pause();v.setAttribute("aria-label","封面暂停")}};</script>';
}

test('B 站卡片悬停、暂停残留和正片主播放区',async t=>{
    const b=await launch({offline:true}); t.defer(b.close);
    const page=await b.open('about:blank');
    await intercept(page,['https://*/*'],u=>['text/html; charset=utf-8',pageHtml(u.href===watch,u.hostname==='search.bilibili.com')]);
    await page.send('Page.navigate',{url:listings[0]});
    const tab=await b.tabId('www.bilibili.com'), p=await panel(b,tab,u=>['application/json',JSON.stringify(
        u.pathname.endsWith('/view') ? {code:0,data:part} : {code:0,...playback})]);
    const move=(x,y)=>page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    const counts=()=>p.eval('["video","all"].map(k=>Number(filterButtons.get(k).lastElementChild.textContent))');
    const rows=()=>p.eval('groups.filter(g=>g.biliId).map(g=>[g.kind,g.point?.id,g.point?.biliMain,g.tracks.map(t=>t.record.url),choice(g).key])');
    const shown = (title,playing) => call(p,(title,playing)=>frames.get(0)?.items.some(i=>i.title===title && i.loaded && i.playing===playing),title,playing);

    for (const address of [...listings,watch]) {
        const isWatch=address===watch;
        if (address!==listings[0]) await page.send('Page.navigate',{url:address});
        assert.ok(await until(()=>call(p,url=>!loading && frames.get(0)?.ready && frames.get(0).url===url,address)),address);
        if (isWatch) {
            assert.ok(await until(()=>p.eval('groups.some(g=>g.biliId==="918274" && g.point?.biliMain && g.tracks.filter(t=>t.kind==="video").length===2)')));
            await call(p,()=>{
                const select=document.querySelector('#cards .quality-tier');
                select.value='qn:32';
                select.dispatchEvent(new Event('change'));
            });
            assert.ok(await until(()=>call(p,url=>choice(groups.find(g=>g.biliId)).record.url===url,videoUrl(30032))));
        }
        const original=await counts(), sources=await rows();
        assert.equal(original[0],isWatch ? 1 : 0,address);
        if (!isWatch) assert.equal(original[1],0,address);
        else assert.ok(sources.flatMap(g=>g[3]).includes(videoUrl(30080)));

        await move(220,130); await move(40,30);
        assert.ok(await until(()=>shown('封面播放',true)),address+' hover video plays');
        async function stable(phase) {
            await p.eval('render()');
            assert.deepEqual(await counts(),original,address+' '+phase);
            assert.equal(await p.eval('groups.some(g=>g.playerOnly)'),false,address+' '+phase);
            if (isWatch) assert.deepEqual(await rows(),sources,'main file and selected quality '+phase);
        }
        await stable('playing');
        await move(220,130);
        assert.ok(await until(()=>shown('封面暂停',false)),address+' preview stays mounted and paused');
        await stable('paused');
        for (const css of ['opacity:0','visibility:hidden']) {
            await call(page,css=>{
                card.lastElementChild.style.cssText=css;
                card.querySelector('video').setAttribute('aria-label',css);
            },css);
            assert.ok(await until(()=>shown(css,false)),address+' '+css);
            await stable(css);
        }
        if (isWatch) {
            await page.eval('card.className="";card.querySelector("a").remove();card.lastElementChild.style.cssText=""');
            await move(40,30);
            assert.ok(await until(()=>shown('封面播放',true)));
            await stable('playing without a card class or link');
            await move(220,130);
            assert.ok(await until(()=>shown('封面暂停',false)));
            await stable('paused without a card class or link');

            // During a remount the identified player shell can temporarily be empty.
            // Its sibling video still owns the selected files. The earlier recommendation does not.
            await page.eval('card.className="video-page-card-small";const shell=document.querySelector("#bilibili-player");shell.after(shell.firstElementChild);main.setAttribute("aria-label","正片移位")');
            assert.ok(await until(()=>shown('正片移位',false)));
            assert.equal(await p.eval('frames.get(0).items.find(i=>i.title==="正片移位").biliMain'),true);
            await stable('empty main shell');
            // Use different metadata in the page world to detect a read from the wrong element.
            await page.eval('Object.defineProperty(card.querySelector("video"),"mediaKeys",{get(){throw Error("read recommendation")}})');
            assert.equal(await p.eval('readBiliPlayer(tabId,videoRoute,currentVideo.cid).then(info=>info.menuCid)'),String(part.cid));
            await call(page,(part,urls)=>{
                let current=32;
                window.player={
                    getManifest:()=>part,getVideoInfo:()=>part,getSupportedQualityList:()=>[32,64],
                    getQuality:()=>({realQ:current}),getMediaInfo:()=>({playUrl:urls[current]}),
                    requestQuality:id=>{current=id;}
                };
            },part,{32:videoUrl(30032),64:videoUrl(30064)});
            await p.eval('resolveVideo(true)');
            assert.ok(await until(()=>p.eval('currentVideo.canSwitch && document.querySelector("#cards .quality-tier option[value=\'qn:64\']")')));
            await call(p,()=>{
                const select=document.querySelector('#cards .quality-tier');
                select.value='qn:64'; select.dispatchEvent(new Event('change'));
            });
            assert.ok(await until(()=>call(p,url=>choice(groups.find(g=>g.biliId)).record.url===url,videoUrl(30064))));
            await page.eval('card.remove();main.removeAttribute("controls");main.parentElement.classList.add("inline-player");Object.defineProperty(main,"mediaKeys",{value:{}})');
            assert.equal(await p.eval('readBiliPlayer(tabId,videoRoute,currentVideo.cid).then(info=>!!info && !info.menuCid && !info.dash)'),true);
        }
    }
    assert.deepEqual(p.errors,[]);
    t.check('首页、搜索、分区、动态与空间页的静音封面在四种状态下都不增加占位与分类计数',true);
    t.check('播放页推荐预览排在 DOM 前方时，主播放区、可下载音画地址与当前版本仍保持稳定',true);
    t.check('根内正片与无标记推荐同屏，及根容器暂空时，均可继续定位正片与用户选定的 480p 版本',true);
});
