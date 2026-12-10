'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {launch,serve,send,fixture,intercept,test,until,sleep} = require('./lib/harness');
const {call,click,check,checkAllHistory,checkContrast,json,host,panel} = require('./lib/bili-batch');
const {pictureInfo,videoCodec,boxes} = require('./lib/mp4');
const policy = {mode:'full',quality:'120',codec:'auto',audio:'aac',prefix:true,subfolder:true};
const item = (cid,title=String(cid)) => ({cid:String(cid),aid:cid,key:'av'+cid+'/p1',title});
const keys = [
    ['7cd084941338484aae1ad9425b84077c','4932caff0ff746eab6f01bf08b70ac45','ea1db124af3c7062474693fa704f4ff8'],
    ['0123456789gH_~-Z0123456789gH_~-Z','Z-~_Hg9876543210Z-~_Hg9876543210','1022g87ZZ~gZ532_H45--953~_-8_96~']
];
test('离屏 B 站批量队列、WBI、真实合并与熔断恢复',async t => {
    const b = await launch({offline:true}); t.defer(b.close);
    const regular = fixture('youtube-picture.m4s'), hevc = fixture('bili-hevc-1080.m4s'), aac = fixture('youtube-sound.m4s');
    let release, firstFailed = true, throttle = true, cdnLimited = true, sticky = -352;
    const site = await serve((req,res,u) => {
        if (u.pathname === '/hold.mp4') { release = () => send(req,res,fixture('video.mp4'),'video/mp4'); return true; }
        if (u.pathname === '/broken') { res.writeHead(503); res.end(); return true; }
        if (u.pathname === '/cdn-limit') {
            if (cdnLimited) { res.writeHead(429); res.end(); }
            else send(req,res,regular,'video/mp4');
            return true;
        }
        const media = {'/avc':regular,'/avc-backup':regular,'/hevc':hevc,'/aac':aac,'/flac':fixture('preview-flac.m4s')};
        if (media[u.pathname]) { send(req,res,media[u.pathname],'application/octet-stream'); return true; }
    });
    t.defer(site.close);
    const addr = p => site.origin+p;
    const dash = {video:[{id:80,height:1080,codecs:'avc1',baseUrl:addr('/broken'),backupUrl:[addr('/broken'),addr('/avc-backup')]},
        {id:80,height:1080,codecs:'hvc1',baseUrl:addr('/hevc')}],
        audio:[{id:30280,codecs:'mp4a.40.2',baseUrl:addr('/aac')}],flac:{audio:{id:30251,codecs:'flac',baseUrl:addr('/flac')}}};
    const logs = [], signatures = [], unexpected = [];
    let nav = 0, rejectedKey = false;
    const h = await host(b,u=>{
        const cid = Number(u.searchParams.get('cid')), ep = Number(u.searchParams.get('ep_id'));
        logs.push([u.pathname,cid || ep]);
        if (u.pathname === '/x/web-interface/nav') {
            const [img,sub] = keys[Math.min(nav++,1)];
            return json({code:0,data:{wbi_img:{img_url:'https://local.test/'+img+'.png?redirect=/other.png',sub_url:'https://local.test/'+sub+'.webp#new'}}});
        }
        if (u.pathname.includes('/seasons_archives_list')) return json({code:0,data:{meta:{name:'Collection'},page:{total:6},
            archives:[1,2,3,4,5,6].map(i=>({aid:9100+i,cid:i===1 ? null : 9100+i,title:'Item '+i}))}});
        if (u.pathname === '/x/web-interface/view') return json({code:0,data:{cid:Number(u.searchParams.get('aid'))}});
        if (u.pathname.startsWith('/pgc/player/web/')) {
            if (ep === 1) return json({code:0,result:{video_info:{quality:80,durl:[{url:addr('/hold.mp4')}]}}});
            if (ep === 3) return json({code:0,result:{video_info:{dash},play_view_business_info:{is_preview:1}}});
            if (ep === 4) return json({code:0,result:{video_info:{is_drm:1,dash}}});
            if (u.pathname.includes('/v2/')) return json({code:0,result:{video_info:{dash:{video:[],audio:[]}}}});
            return json({code:0,result:{quality:80,durl:[{url:addr('/video.mp4')}]}});
        }
        if (u.pathname === '/x/player/wbi/playurl') {
            const query = u.search.slice(1).split('&w_rid=')[0];
            const expected = crypto.createHash('md5').update(query+keys[Math.min(nav-1,1)][2]).digest('hex');
            signatures.push(expected===u.searchParams.get('w_rid') && Object.keys(Object.fromEntries(new URLSearchParams(query))).join() ===
                [...new URLSearchParams(query).keys()].sort().join() && Math.abs(Date.now()/1000-Number(u.searchParams.get('wts'))) < 90);
            if (cid === 9101 && !rejectedKey) { rejectedKey = true; return json({code:-352}); }
            if (cid === 9101) return json({code:0,data:{dash:{video:dash.video,audio:dash.audio}}});
            if (cid === 9102 && throttle) return ['application/json','{}',412];
            if (cid === 9103 || cid === 9104) return json({code:0,data:{dash,[cid === 9103 ? 'is_preview' : 'is_drm']:true}});
            if (cid === 9105 && firstFailed) return json({code:-500});
            if (cid === 9201 && sticky) return sticky === 429 ? ['application/json','{}',429] : json({code:sticky});
            if (cid === 9300) return json({code:-10403});
            if (cid === 9193) return json({code:0,data:{dash:{...dash,video:[
                {id:120,codecs:'hvc1',baseUrl:addr('/unused-4k')},{id:32,codecs:'avc1'},...dash.video]}}});
            if (cid === 9400) return json({code:0,data:{dash:{...dash,video:[{...dash.video[0],baseUrl:addr('/cdn-limit'),backupUrl:[addr('/avc-backup')]}]}}});
            return json({code:0,data:{dash}});
        }
        unexpected.push(u.href); return json({code:-404});
    });
    // Observe the real fetch options and the scoped DNR rule while it is installed.
    await b.sw.eval('chrome.runtime.onMessage.addListener((msg,sender,reply)=>{if(!msg.inspectBatchRule)return;'+
        'chrome.declarativeNetRequest.getSessionRules().then(rs=>reply(rs.find(r=>r.condition.urlFilter==="|"+msg.inspectBatchRule+"|")));return true})');
    await h.eval('window.audit=[];const nativeFetch=window.fetch;window.fetch=async function(url,opts){'+
        'if(String(url).startsWith("https://api.bilibili.com/")){const rule=await chrome.runtime.sendMessage({inspectBatchRule:url});'+
        'audit.push({url,credentials:opts.credentials,rule})}return nativeFetch.call(this,url,opts)}');
    const page = await b.open('about:blank'); await intercept(page,['https://*/*'],()=>['text/html','<!doctype html><title>Local space</title>']);
    await page.send('Page.navigate',{url:'https://space.bilibili.com/78/lists/49?type=season'});
    const id = await b.tabId('/lists/49');
    let p = await panel(b,id);
    const command = (op,data) => call(p,(op,args)=>mediaCommand(op,args),op,data);
    const submit = (title,items,overrides={},extra={}) => command('batchStart',{request:{title,catalog:title,items,policy:{...policy,...overrides},...extra}});
    const get = async name => (await h.eval('BiliBatches.views()')).find(job=>job.title === name);
    const done = async name => {
        assert.ok(await until(async()=>(await get(name))?.state==='done',20000),name+' completes');
        return get(name);
    };
    const file = (...names) => fs.readFileSync(path.join(b.downloads,...names));
    await submit('Gate',[{epId:'1',key:'ep/1',title:'hold'}]);
    assert.ok(await until(()=>release));
    await p.eval('SnagFolders.configure({mode:"browser",relative:"Library"})');
    await b.sw.eval('chrome.storage.sync.set({saveAs:true})');
    await check(p,'G.saveAs===true');
    await click(p,'bili-entry'); await check(p,'$id("bili-rows").children.length===6'); await click(p,'bili-all');
    await click(p,'bili-start'); await check(p,'$id("bili-workbench").hidden');
    assert.ok((await get('Collection')).rows.every(r=>r.state==='queued'));
    assert.ok(!logs.some(([path])=>path.includes('/wbi/') || path.endsWith('/nav') || path.endsWith('/view')));
    assert.equal(await p.eval('$id("downloads-panel").hidden'),true);
    await click(p,'downloads-toggle');
    await check(p,'document.querySelectorAll("#downloads-active [data-kind=bili]").length===2 && !document.querySelector(".download-child")');
    const liveRules = await b.sw.eval('chrome.declarativeNetRequest.getSessionRules()');
    // The media headers for the held body already arrived at the local server.
    const held = site.log.find(r=>r.path==='/hold.mp4');
    assert.equal(held.headers.referer,'https://www.bilibili.com/'); assert.equal(held.headers.origin,'https://www.bilibili.com');
    assert.ok(liveRules.every(rule=>rule.condition.tabIds?.includes(-1) || rule.id < 1620000000));
    await p.close(); await page.close(); release();
    assert.ok(await until(async()=>(await get('Collection'))?.limit===412,20000));
    const paused = await get('Collection');
    assert.deepEqual(paused.rows.map(r=>r.state),['done','queued','queued','queued','queued','queued']);
    assert.deepEqual(logs.filter(([path])=>path.includes('/wbi/')).map(([,cid])=>cid),[9101,9101,9102]);
    assert.equal(nav,2); await sleep(200);
    assert.ok(!logs.some(([,cid])=>cid===9103));
    const first = file('Library','Collection','001 - Item 1.mp4');
    assert.deepEqual(pictureInfo(first),{frames:720,fps:60,seconds:12}); assert.equal(videoCodec(first),'avc1');
    assert.equal(paused.rows[0].audioCodec,'AAC');
    assert.equal(paused.rows[0].quality,80); assert.equal(paused.rows[0].codec,'H.264');
    assert.ok(site.log.some(r=>r.path==='/avc-backup'));
    t.check('队列等待时没有预取，缺 CID 按需补全；WBI -352 刷新一次，降档、备用 CDN、关页后真实 MP4 落盘',true);
    await b.open('about:blank');
    const otherId = await b.sw.eval('chrome.tabs.query({active:true,currentWindow:true}).then(t=>t[0].id)');
    p = await panel(b,otherId);
    await click(p,'downloads-toggle');
    const batchEntry = 'document.querySelector(".download-entry[data-id=' + paused.id + ']")';
    await check(p,batchEntry+'?.dataset.state==="paused"');
    await p.eval(batchEntry+'.querySelector("summary").click()');
    await check(p,batchEntry+'.innerText.includes(i18n("batchLimited","412"))');
    assert.deepEqual(paused.destination,{folder:'',path:'Library/Collection'});
    await check(p,batchEntry+'.innerText.includes(i18n.folderBrowser+" / Library / Collection")');
    await checkContrast(p,['#downloads-panel']);
    throttle = false;
    await p.eval(batchEntry+'.querySelector("[data-action=resume]").click()'); await p.close();
    let finished = await done('Collection');
    assert.deepEqual(finished.rows.map(r=>r.state),['done','done','skipped','skipped','failed','done']);
    assert.equal(finished.rows[1].audioCodec,'FLAC');
    const losslessPath = await b.sw.eval('chrome.downloads.search({id:'+finished.rows[1].fileId+'}).then(([f])=>f.filename)');
    const losslessVideo = fs.readFileSync(losslessPath);
    assert.ok(losslessVideo.includes(Buffer.from('fLaC')) || losslessVideo.includes(Buffer.from('A_FLAC')),'saved video contains a FLAC track');
    assert.deepEqual(finished.rows.slice(2,4).map(r=>r.error),['batchPreview','batchDrm']);
    assert.ok(finished.rows[0].fileId!=null && finished.rows[0].size===first.length);
    p = await panel(b,otherId);
    await click(p,'downloads-toggle');
    const savedBatch = 'document.querySelector("#downloads-history .download-entry[data-id=' + finished.id + ']")';
    await checkAllHistory(p,'!!'+savedBatch);
    await p.eval(savedBatch+'.querySelector("summary").click()');
    await check(p,savedBatch+'.querySelectorAll(".download-child").length===6');
    const losslessRow = savedBatch+'.querySelectorAll(".download-child")[1]';
    await check(p,losslessRow+'.innerText.includes("1080P") && '+losslessRow+'.innerText.includes("FLAC")');
    await check(p,savedBatch+'.querySelector("[data-state=skipped]").innerText.includes(i18n.batchPreview)');
    assert.ok(await p.eval(savedBatch+'.querySelector(".download-child[data-state=done] [data-action=show-file]")!==null'));
    assert.equal(await p.eval("document.querySelectorAll('#downloads-history [data-kind=browser]').length"),0);
    await b.sw.eval('chrome.downloads.erase({id:'+finished.rows[1].fileId+'})');
    await check(p,losslessRow+'.dataset.missing==="true" && !'+losslessRow+'.querySelector("[data-action=open-file],[data-action=show-file],[data-action=delete-file]")');
    assert.deepEqual(fs.readFileSync(losslessPath),losslessVideo,'erasing the native record preserves the episode file');
    assert.ok(await p.eval(savedBatch+'.querySelector(".download-child [data-action=open-file]")'),'other completed episodes remain available');
    await p.eval('(()=>{const s='+savedBatch+'.querySelector("select");s.value="failed";s.dispatchEvent(new Event("change"))})()');
    await check(p,savedBatch+'.querySelectorAll(".download-child:not([hidden])").length===1 && '+savedBatch+'.querySelector(".download-child:not([hidden])").dataset.state==="failed"');
    firstFailed = false; await p.eval(savedBatch+'.querySelector("[data-action=retry-failed]").click()');
    assert.ok(await until(async()=>(await get('Collection'))?.rows[4].state==='done'));
    finished = await done('Collection');
    assert.equal(finished.rows[4].state,'done');
    t.check('HTTP 412 后可从任意页的下载面板恢复，已存分集显示实际画质和音轨，支持筛选及重试失败项',true);

    await submit('AAC',[item(9190,'music')],{mode:'audio'}); await done('AAC');
    assert.ok(boxes(file('AAC','001 - music.m4a')).some(box=>box.name==='moov'));
    await submit('Lossless',[item(9191,'music')],{mode:'audio',audio:'best'}); await done('Lossless');
    assert.equal(file('Lossless','001 - music.flac').toString('ascii',0,4),'fLaC');
    await submit('HEVC',[item(9192,'picture')],{mode:'video',codec:'H.265'}); const coded = await done('HEVC');
    assert.equal(videoCodec(file('HEVC','001 - picture.mp4')),'hvc1'); assert.equal(coded.rows[0].codec,'H.265');
    const partial = {cid:'9193',at:Date.now(),tiers:[120],dash:{video:[{id:120,codecs:'hvc1',baseUrl:addr('/unused-4k')}]}};
    await submit('Minimum',[item(9193,'picture')],{mode:'video',quality:'32',codec:'H.265'},{captured:partial});
    const minimum = (await done('Minimum')).rows[0];
    assert.deepEqual([minimum.state,minimum.quality,minimum.codec],['done',80,'H.265']);
    assert.equal(videoCodec(file('Minimum','001 - picture.mp4')),'hvc1');
    assert.ok(logs.some(([p,cid])=>p==='/x/player/wbi/playurl' && cid===9193));
    assert.ok(!site.log.some(({path})=>path==='/unused-4k'));
    t.check('画质全部超过上限时，忽略无地址的低档，重新核对不完整缓存并按最低可用档及编码偏好保存',true);
    await submit('PGC',[2,3,4].map(n=>({epId:String(n),key:'ep/'+n,title:n===2 ? 'Direct' : String(n)})));
    const pgc = await done('PGC');
    assert.deepEqual(pgc.rows.slice(1).map(r=>r.error),['batchPreview','batchDrm']);
    assert.ok(!logs.some(([p,id])=>p==='/pgc/player/web/playurl' && [3,4].includes(id)));
    assert.deepEqual(logs.filter(([,id])=>id===2).map(([path])=>path),['/pgc/player/web/v2/playurl','/pgc/player/web/playurl']);
    assert.deepEqual(file('PGC','001 - Direct.mp4'),fixture('video.mp4'));
    const calls = logs.length;
    await submit('Current',[item(9299)],{quality:'80'},{captured:{cid:'9299',at:Date.now(),dash}});
    await done('Current'); assert.equal(logs.length,calls);
    t.check('AAC 与 FLAC 文件、真实 HEVC 无声视频、番剧 v2 回退单文件及当前集轨道复用',true);

    for (const code of [-352,-799,429]) {
        sticky = code;
        const title = 'Limit '+Math.abs(code);
        const before = logs.length, batchId = await submit(title,[item(9201),item(9300),item(9301)]);
        assert.ok(await until(async()=>(await get(title))?.limit===code));
        const calls = logs.slice(before);
        assert.equal(calls.filter(([path])=>path.includes('/wbi/')).length,code===-352 ? 2 : 1);
        assert.equal(calls.filter(([path])=>path.endsWith('/nav')).length,code===-352 ? 1 : 0);
        await command('batchControl',{id:batchId,key:'av9301/p1',action:'remove'});
        sticky = 0; await command('batchControl',{id:batchId,action:'resume'});
        const result = await done(title);
        assert.deepEqual(result.rows.map(r=>r.state),['done','skipped','removed']);
        assert.equal(result.rows[1].code,-10403);
        await command('batchControl',{id:batchId,action:'clear'}); assert.equal(await get(title),undefined);
    }
    assert.ok(signatures.length>12 && signatures.every(Boolean),'all WBI signatures checked independently with Node crypto');
    const audit = await h.eval('audit');
    assert.ok(audit.length>12);
    for (const entry of audit) {
        assert.equal(entry.credentials,'include');
        const {condition,action} = entry.rule;
        assert.deepEqual(condition.tabIds,[-1]); assert.deepEqual(condition.initiatorDomains,[b.extId]);
        const origin = entry.url.includes('/web-space/') ? 'https://space.bilibili.com' : 'https://www.bilibili.com';
        const values = Object.fromEntries(action.requestHeaders.map(h=>[h.header.toLowerCase(),h.value]));
        assert.equal(values.referer,origin+'/'); assert.equal(values.origin,origin);
    }
    assert.ok(site.log.filter(r=>r.method==='GET').every(r=>r.headers.referer==='https://www.bilibili.com/' && r.headers.origin==='https://www.bilibili.com'));
    assert.deepEqual(unexpected,[]);
    assert.ok(await until(()=>h.eval('(async()=>{for await(const name of root.keys())return false;return true})()')));
    assert.ok(await until(()=>b.sw.eval('chrome.declarativeNetRequest.getSessionRules().then(rs=>!rs.some(r=>r.id>=1620000000 && r.id<1621000000))')));
    assert.deepEqual(h.errors,[]); assert.deepEqual(p.errors,[]);
    t.check('逐次独立验证 WBI 与来源标头，持续 -352、-799、429 保留队首，无权限跳过，移出/清理后 OPFS 与规则无残留',true);

    release = null;
    const manual = await submit('Manual',[{epId:'1',key:'ep/1',title:'held'},item(9900)]);
    assert.ok(await until(()=>release));
    await command('batchControl',{id:manual,action:'pause'});
    assert.ok(await until(async()=>(await get('Manual')).rows.every(r=>r.state==='queued')));
    release = null; await command('batchControl',{id:manual,action:'resume'}); assert.ok(await until(()=>release));
    await command('batchControl',{id:manual,action:'cancel'});
    assert.deepEqual((await done('Manual')).rows.map(r=>r.state),['removed','removed']);
    assert.ok(!logs.some(([,cid])=>cid===9900));
    assert.ok(await h.eval('(async()=>{for await(const name of root.keys())return false;return true})()'));
    t.check('手动暂停可中止在途集并保留位置，继续后取消剩余不再取流且释放临时文件',true);
    const beforeCdn = site.log.length;
    const cdn = await submit('CDN limit',[item(9400),item(9401)]);
    assert.ok(await until(async()=>(await get('CDN limit'))?.limit===429));
    assert.ok(!site.log.slice(beforeCdn).some(r=>r.path==='/avc-backup'));
    assert.ok(!logs.some(([,cid])=>cid===9401));
    cdnLimited = false; await command('batchControl',{id:cdn,action:'resume'});
    assert.ok((await done('CDN limit')).rows.every(r=>r.state==='done'));
    t.check('媒体 CDN 的 429 也暂停整批，暂停期间不切备用源、不取下一集',true);
});
