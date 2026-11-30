'use strict';

const assert = require('node:assert/strict');
const {launch,intercept,test,sleep} = require('./lib/harness');
const {call,click,input,check,checkContrast,json,host,panel} = require('./lib/bili-batch');
const base = 'https://www.bilibili.com', space = 'https://space.bilibili.com/42';
const video = {bvid:'BV1Combo',aid:701,title:'Video',pages:[1,2,3,4,5].map(i=>({page:i,cid:700+i,part:'Part '+i,duration:i*15}))};
const nested = {bvid:'BV1Nested',aid:810,title:'Nested'};
const subparts = [1,2].map(i=>({cid:810+i,page:i,part:'Nested part '+i}));
const collection = {id:770,title:'My collection',sections:[{id:1,title:'Disc A',episodes:[{...nested,pages:subparts}]},{id:2,title:'Disc B',
    episodes:[{bvid:'BV1Other',aid:900,cid:901,videos:1,title:'Encore'}]}]};
const main = {season_id:44,title:'Show',episodes:[1,2].map(i=>({id:100+i,cid:400+i,title:String(i),long_title:'Main '+i,duration:60000,status:i === 2 ? 13 : 2})),
    section:[{id:88,title:'PV & OST',episodes:[{id:202,cid:422,title:'PV'}]}]};
const joined = {...video,ugc_season:collection};
const large = {bvid:'BV1Large',aid:7600,cid:7601,title:'Long collection',pages:[{cid:7601,page:1}],
    ugc_season:{id:880,title:'Long collection',sections:[
        {id:1,title:'Episodes',episodes:Array.from({length:116},(_,i)=>({aid:12000+i,cid:22000+i,title:'Episode '+(i+1)}))},
        {id:2,title:'Parts',episodes:[{...nested,cid:811,videos:2},{aid:818,cid:821,title:'Embedded',pages:[],arc:{pages:[
            {cid:821,page:1,part:'Part A'},{cid:822,page:2,part:'Part B'}]}}]}
    ]}};
function markup(state) {
    return ['text/html; charset=utf-8','<!doctype html><title>Local fixture</title><script>window.__INITIAL_STATE__='+JSON.stringify(state)+'</script><h1>Local fixture</h1>'];
}
test('六类 B 站目录、选集手势与工作台',async t => {
    const b = await launch({offline:true}); t.defer(b.close);
    const api = [], passive = [];
    let many = false;
    function reply(u) {
        api.push([u.pathname,Object.fromEntries(u.searchParams)]);
        if (u.pathname === '/x/web-interface/view') return json({code:0,data:u.searchParams.get('bvid')===large.bvid ? large : {...nested,pages:subparts}});
        if (u.pathname === '/x/v2/history/toview') return json({code:0,data:{list:many ?
            Array.from({length:51},(_,i)=>({aid:2700+i,title:'Later '+i})) : [video]}});
        if (u.pathname === '/x/v3/fav/folder/created/list-all') return json({code:0,data:{list:[{id:501,title:'Folder A'},{id:502,title:'Folder B'}]}});
        if (u.pathname === '/x/v3/fav/resource/list') {
            const p = Number(u.searchParams.get('pn'));
            return json({code:0,data:{info:{title:'Folder '+u.searchParams.get('media_id'),media_count:4},has_more:p<3,
                medias:p === 1 ? [{...nested,page:2},{id:88,title:'已失效视频',attr:9}] : [{bvid:'BV1Fav'+p,title:'Fav '+p}]}});
        }
        if (u.pathname === '/x/series/series') return json({code:0,data:{meta:{name:'Actual series'}}});
        if (['/x/polymer/web-space/seasons_archives_list','/x/series/archives'].includes(u.pathname)) {
            const p = Number(u.searchParams.get('page_num') || u.searchParams.get('pn'));
            return json({code:0,data:{meta:{name:'Space fixtures'},page:{total:21},archives:[{bvid:'BV1Space'+p,title:'Archive '+p}]}});
        }
        return json({code:-404});
    }
    await host(b,reply);
    const page = await b.open('about:blank');
    await intercept(page,['https://*/*'],u=>{
        if (u.pathname === '/x/player/wbi/playurl') return json({code:0,is_preview:1,data:{}});
        if (u.pathname.includes('/video/BV1Combo')) return markup({videoData:joined});
        if (u.pathname.includes('/video/BV1Large')) return markup({videoData:large});
        if (u.pathname.includes('/video/BV1Other')) return markup({videoData:{...collection.sections[1].episodes[0],ugc_season:collection}});
        if (u.pathname.includes('/video/BV1Single')) return markup({videoData:{bvid:'BV1Single',title:'Single',cid:777}});
        if (u.pathname.includes('/bangumi/')) return markup({mediaInfo:main,epList:main.episodes,sections:main.section});
        return markup({});
    });
    const visit = url => page.send('Page.navigate',{url});
    await visit(base+'/video/BV1Combo');
    const id = await b.tabId('/video/BV1Combo');
    const p = await panel(b,id,u=>{ passive.push(u.pathname); return u.pathname === '/pgc/view/web/season' ? json({code:0,result:main}) : json({code:-404}); });
    const rows = '#bili-rows .episode-row', marks = () => p.eval('document.querySelectorAll("#bili-rows input:checked").length');
    const tab = n => p.eval('document.querySelectorAll("#bili-tabs button")['+n+'].click()');
    const ready = async count => check(p,'document.querySelectorAll("'+rows+'").length==='+count+' && !$id("bili-workbench").hidden');
    const open = async () => { await check(p,'!$id("bili-entry").hidden'); await click(p,'bili-entry'); };
    await page.eval('window.__playinfo__={data:{accept_quality:[80],dash:{video:[{id:80,codecs:"avc1",baseUrl:"https://cdn.bilivideo.com/a/701-1-30080.m4s"}]}}}');
    await click(p,'rescan'); await check(p,'batchCaptured?.cid==="701"');
    await page.eval('fetch("https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1Combo&cid=701").then(r=>r.json())');
    await check(page,'window.__snagBiliList?.(701)?.restricted===true');
    await click(p,'rescan'); await check(p,'currentVideo?.cid==="701" && batchCaptured===null');
    await open(); await ready(5);
    assert.equal(await p.eval('document.querySelectorAll("#bili-tabs button").length'),3);
    await tab(1); await ready(2);
    assert.match(await p.eval('$id("bili-rows").textContent'),/Nested part 2/);
    assert.deepEqual(api,[]);
    await click(p,'bili-all'); await tab(0);
    await input(p,'bili-search','Part 3'); await click(p,'bili-all');
    assert.equal(await marks(),1); assert.match(await p.eval('$id("bili-all").textContent'),/1/);
    await click(p,'bili-clear-search'); assert.equal(await marks(),1);
    await input(p,'bili-range','１～２，5-4、oops'); await click(p,'bili-apply');
    assert.match(await p.eval('$id("bili-note").textContent'),/oops/); assert.equal(await marks(),1);
    await checkContrast(p,['#bili-note','#bili-rows .work-badge']);
    await input(p,'bili-range','１～２，5-4、-1、5-');
    await p.eval('$id("bili-range").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
    assert.equal(await marks(),5);
    await click(p,'bili-clear');
    await p.eval('(()=>{const r=document.querySelectorAll("#bili-rows .episode-row");r[0].click();r[3].dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))})()');
    assert.equal(await marks(),4);
    await tab(2); await click(p,'bili-all'); await tab(0);
    assert.match(await p.eval('$id("bili-start").textContent'),/5/);
    await input(p,'bili-search','Part');
    await page.eval('history.pushState(null,"","?p=2")');
    await check(p,'batchRoute?.part===2 && !loading && $id("bili-rows").querySelectorAll("input:checked").length===4');
    assert.equal(await p.eval('$id("bili-search").value'),'Part'); assert.equal(await p.eval('$id("bili-new").hidden'),true);
    await check(p,'$id("bili-rows").children[1].textContent.includes(i18n.batchCurrent)');
    await visit(base+'/video/BV1Other'); await check(p,'batchRoute?.id==="BV1Other" && !loading && $id("bili-new").hidden && !$id("bili-entry").hidden');
    assert.equal(await marks(),4);
    await click(p,'bili-adjust');
    for (const width of [320,740]) {
        await p.send('Emulation.setDeviceMetricsOverride',{width,height:720,mobile:false,deviceScaleFactor:1});
        assert.ok(await p.eval('document.documentElement.scrollWidth<=innerWidth && $id("bili-workbench").scrollWidth<=innerWidth && $id("bili-rows").getBoundingClientRect().height>120'));
    }
    assert.equal(await p.eval('$id("bili-audio").value'),'best');
    await input(p,'bili-mode','audio','change'); await input(p,'bili-audio','aac','change');
    await check(p,'$id("bili-quality").parentElement.hidden && $id("bili-codec").parentElement.hidden');
    await p.eval('$id("bili-search").focus();$id("bili-search").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    assert.equal(await p.eval('$id("bili-search").value'),''); assert.equal(await p.eval('$id("bili-workbench").hidden'),false);
    t.check('多 P 与多节合集并存、嵌套分 P；筛选、范围、Shift、跨组、同合集连播与两种栏宽',true);

    await visit(base+'/bangumi/play/ep102');
    await check(p,'!$id("bili-new").hidden'); await checkContrast(p,['#bili-new']);
    await click(p,'bili-new'); await ready(2);
    await page.eval('window.__PLAYURL_HYDRATE_DATA__={result:{arc:{cid:402},video_info:{dash:{video:[]}},play_view_business_info:{is_drm:1}}}');
    assert.equal(await p.eval('readBiliPlayer(tabId,videoRoute,"402").then(v=>v.batchRestricted)'),true);
    assert.ok(await p.eval('$id("bili-rows").children[1].textContent.includes(i18n.batchVip) && !$id("bili-rows").children[1].querySelector("input").disabled'));
    await tab(1); await ready(1); assert.match(await p.eval('$id("bili-rows").textContent'),/PV/);
    await visit(base+'/bangumi/play/ep202'); await check(p,'batchRoute?.episodeId==="202" && !loading');
    await click(p,'bili-back'); await open(); await ready(1);
    assert.match(await p.eval('$id("bili-tabs").querySelector("[aria-pressed=true]").textContent'),/OST/);
    t.check('番剧正片、官方额外分组、当前集定位与会员项可勾选',true);

    const privatePaths = /toview|\/fav\/|archives|\/series\//;
    async function routePage(url,kind,amount) {
        await click(p,'bili-back');
        const before = api.filter(([path])=>privatePaths.test(path)).length;
        const epoch = await p.eval('generation');
        await visit(url); await check(p,'generation>'+epoch+' && batchRoute?.kind==='+JSON.stringify(kind)+' && !loading');
        await sleep(160);
        assert.equal(api.filter(([path])=>privatePaths.test(path)).length,before);
        assert.ok(!passive.some(path=>privatePaths.test(path)));
        await open(); await ready(amount);
    }
    await routePage(base+'/list/watchlater','watchlater',1);
    await routePage(space+'/favlist','favorites',2);
    assert.ok(await p.eval('$id("bili-rows").children[1].querySelector("input").disabled'));
    await p.eval('$id("bili-rows").children[0].querySelector("button").click()'); await ready(3);
    await click(p,'bili-next'); await ready(4); await click(p,'bili-load-all'); await ready(5);
    await check(p,'$id("bili-pages").hidden');
    await tab(1); await ready(2);
    await click(p,'bili-load-all'); await ready(3); await click(p,'bili-load-all'); await sleep(800);
    assert.ok(!api.some(([path,q])=>path.endsWith('/resource/list') && q.media_id==='502' && q.pn==='3'));
    assert.equal(api.filter(([path,q])=>path.endsWith('/resource/list') && q.media_id==='501').length,3);
    await tab(0); await click(p,'bili-all');
    const priorCount = await marks(); await click(p,'bili-refresh');
    await check(p,'!$id("bili-refresh").disabled && document.querySelectorAll("#bili-rows input:checked").length==='+priorCount);
    await routePage(base+'/list/42?sid=71','space',1);
    await click(p,'bili-next'); await ready(2);
    await routePage(space+'/lists/72?type=series','series',1);
    await click(p,'bili-next'); await ready(2);
    assert.ok(api.some(([path,q])=>path === '/x/series/archives' && q.pn==='2'));
    assert.ok(!api.some(([path,q])=>path.endsWith('/view') && q.bvid?.startsWith('BV1Space')));
    const aliases = ['/watchlater/#/BV1Combo/p2','/medialist/play/watchlater/BV1Combo','/medialist/play/ml512','/list/ml512',
        space+'/channel/collectiondetail?sid=8',space+'/channel/seriesdetail?sid=8',space+'/lists/72?type=season',base+'/bangumi/play/ss44'];
    assert.deepEqual(await call(p,(aliases,base)=>aliases.map(u=>BiliCatalog.route(new URL(u,base).href)?.kind),aliases,base),
        ['watchlater','watchlater','favorites','favorites','season','series','season','pgc']);
    t.check('稍后再看、收藏夹及空间合集/系列按点击分页，失效行禁用，未提前补 CID',true);
    many = true;
    await routePage(base+'/medialist/play/watchlater','watchlater',51);
    await p.eval('window.confirm=message=>{window.batchConfirmations=[...(window.batchConfirmations || []),message];return false}');
    await click(p,'bili-all'); await click(p,'bili-start');
    await check(p,'window.batchConfirmations?.length===1 && batchConfirmations[0].includes("51") && !$id("bili-workbench").hidden && !mediaJobs.some(j=>j.batch)');
    t.check('全部加载可在页间停止，51 集先确认，取消后保留选择',true);
    await click(p,'bili-back'); await visit(base+'/video/BV1Single');
    await check(p,'batchRoute?.id==="BV1Single" && !loading && $id("bili-entry").hidden');
    await visit(base+'/video/BV1Large');
    await check(p,'batchRoute?.id==="BV1Large" && !$id("bili-entry").hidden && !loading');
    const before = api.length, beforePassive = passive.length;
    await open(); await ready(116);
    await tab(1); await ready(3);
    assert.equal(await p.eval('document.querySelectorAll("#bili-rows button").length'),1);
    assert.equal(api.slice(before).length,0);
    assert.ok(!passive.slice(beforePassive).includes('/x/web-interface/view'));
    await p.eval('$id("bili-rows").children[0].querySelector("button").click()'); await ready(4);
    assert.deepEqual(api.slice(before),[['/x/web-interface/view',{bvid:nested.bvid}]]);
    await p.eval('$id("bili-rows").children[1].click()'); await click(p,'bili-refresh');
    await check(p,'!$id("bili-refresh").disabled && $id("bili-rows").children.length===4 && $id("bili-rows").children[1].querySelector("input").checked');
    assert.deepEqual(api.slice(before).map(([,q])=>q.bvid),[nested.bvid,large.bvid]);
    t.check('116 集有 CID 且缺分 P 数的条目打开时零详情请求，内嵌分 P 直接展开，按需展开一次并在刷新后保留选择',true);
    await click(p,'bili-back');
    await visit('https://example.test/nothing'); await check(p,'!batchRoute && !loading && $id("bili-entry").hidden');
    await p.send('Page.reload'); await check(p,'$id("bili-mode").value==="audio" && $id("bili-audio").value==="aac"');
    await b.sw.eval('chrome.storage.local.set({biliBatchPolicy:{mode:"audio"}})');
    await p.send('Page.reload'); await check(p,'$id("bili-mode").value==="audio" && $id("bili-audio").value==="best"');
    assert.deepEqual(p.errors,[]);
    t.check('普通单 P 与站外没有入口，重新打开后保留下载偏好',true);
});
