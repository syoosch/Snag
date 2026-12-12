'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,fixture,intercept,test,until} = require('./lib/harness');
const {call,click,input,check,checkAllHistory,json,host,panel} = require('./lib/bili-batch');
const {pictureInfo} = require('./lib/mp4');
const {verifyClip} = require('./lib/clip-mkv');

const pages = [1,2].map(page=>({page,part:'P'+page,cid:71200+page,duration:12}));
const video = {bvid:'BV1Danmaku',aid:9090,cid:pages[0].cid,title:'弹幕测试',pages};
const captions = pages.map(({cid})=>[
    {id_str:cid+'1',lan:'zh-CN',lan_doc:'中文（简体）',subtitle_url:'//i0.hdslb.com/bfs/subtitle/'+cid+'-zh.json'},
    {id_str:cid+'2',lan:'en',lan_doc:'English',subtitle_url:'//i0.hdslb.com/bfs/subtitle/'+cid+'-en.json'}
]);
const pageLines = [['第一集的中文','First episode in English'],['一条中文字幕','One English subtitle']];
const lines = pageLines[1], [zh,en] = captions[1].map(item=>item.id_str);
const track = (cid,id) => 'https://cdn.bilivideo.com/video/'+cid+'-1-'+id+'.m4s';
function playback(cid) {
    return {code:0,data:{accept_quality:[116],dash:{duration:12,
        video:[{id:116,width:1920,height:1080,codecs:'avc1',frameRate:60,baseUrl:track(cid,30116)}],
        audio:[{id:30280,codecs:'mp4a.40.2',baseUrl:track(cid,30280)}]}}};
}
const comment = cid => '滚动弹幕 '+cid;
function segment(cid) {
    // DmSegMobileReply.elems[0] with ID 1, progress 1000 ms, mode 1 and UTF-8 text.
    const text = Buffer.from(comment(cid));
    const row = Buffer.from([8,1,16,0xe8,7,24,1,32,25,58,text.length,...text]);
    return Buffer.from([10,row.length,...row]);
}
function verifyMKV(bytes,cid,selected=[]) {
    assert.equal(bytes.readUInt32BE(0),0x1a45dfa3,'EBML header');
    // The bundled muxer writes Duration as a double in millisecond ticks.
    const durationAt = bytes.indexOf(Buffer.from([0x44,0x89,0x88]));
    assert.ok(durationAt>0 && Math.abs(bytes.readDoubleBE(durationAt+3)-12000)<100,'a long subtitle must not extend the movie');
    assert.ok(!bytes.includes('outside movie'));
    for (const value of ['matroska','V_MPEG4/ISO/AVC','A_AAC'])
        assert.ok(bytes.includes(value),'missing MKV content '+value);
    assert.equal(bytes.includes('S_TEXT/ASS'),!!cid);
    if (cid) for (const value of ['[V4+ Styles]','\\move(',comment(cid)]) assert.ok(bytes.includes(value),value);
    assert.equal(bytes.toString('latin1').split('S_TEXT/UTF8').length-1,selected.length,'separate subtitle tracks');
    for (const line of pageLines.flat()) assert.equal(bytes.includes(line),selected.includes(line),line);
    assert.ok(bytes.length>140000,'audio and video payloads');
}

test('B 站可选弹幕、多语言字幕和分 P 批量保存',async t=>{
    const b = await launch({offline:true}); t.defer(b.close);
    const picture = fixture('youtube-picture.m4s'), sound = fixture('youtube-sound.m4s');
    const current = pages[1].cid, binary = 'application/octet-stream';
    const requests = [], media = [], other = [], lookups = [], subtitles = [];
    let denied = false, missingEnglish = false, emptyComments = false, clipping = false, expired = false;
    const renewed = track(current,30116)+'?token=renewed';
    const h = await host(b,u=>{
        const oid = Number(u.searchParams.get('oid'));
        if (u.hostname==='api.bilibili.com' && u.pathname.startsWith('/x/v2/dm/web/')) {
            requests.push([u.pathname.split('/').at(-1),oid,u.searchParams.get('segment_index')]);
            if (denied) return ['text/plain','unavailable',403];
            if (u.pathname.endsWith('/view')) return [binary,Buffer.from([34,2,16,1])]; // dmSge.total = 1
            if (u.pathname.endsWith('/seg.so')) return [binary,emptyComments ? Buffer.from([16,0]) : segment(oid)];
        }
        for (const [i,{cid}] of pages.entries()) {
            if (u.href===track(cid,30116) || u.href===track(cid,30080) || u.href===renewed) {
                media.push(u.href);
                return expired && u.href===track(cid,30116) ? ['text/plain','expired',403] : ['video/mp4',picture];
            }
            if (u.href===track(cid,30280)) { media.push(u.href); return ['audio/mp4',sound]; }
            const index = captions[i].findIndex(item=>u.href==='https:'+item.subtitle_url);
            if (index>=0) {
                subtitles.push(captions[i][index].id_str);
                const content = pageLines[i][index];
                if (clipping) return json({body:index ? [{from:5.74,to:6.39,content:'English line'}] : [
                    {from:2,to:4.8,content:'区间外'},{from:4.9,to:5.5,content:'跨起点'},
                    {from:6.62,to:8,content:'跨终点'},{from:8,to:10,content:'区间外'}]});
                return json({body:index ? [{from:1,to:3,content}] :
                    [{from:1,to:39,content},{from:41,to:44,content:'outside movie'}]});
            }
        }
        if (u.hostname==='api.bilibili.com' && u.pathname==='/x/player/wbi/v2') {
            const cid = Number(u.searchParams.get('cid')), i = pages.findIndex(item=>item.cid===cid);
            lookups.push(cid);
            if (i<0) return json({code:-404});
            const available = emptyComments && i===1 ? [] : missingEnglish && i===1 ? captions[i].slice(0,1) : captions[i];
            return json({code:0,data:{aid:video.aid,bvid:video.bvid,cid,subtitle:{subtitles:available}}});
        }
        other.push(u.pathname);
        if (u.pathname==='/x/web-interface/nav') return json({code:0,data:{wbi_img:{
            img_url:'https://local.test/0123456789abcdef0123456789abcdef.png',
            sub_url:'https://local.test/fedcba9876543210fedcba9876543210.png'}}});
        if (u.pathname==='/x/player/wbi/playurl') return json(playback(u.searchParams.get('cid')));
        return json({code:-404});
    });
    const page = await b.open('about:blank');
    await intercept(page,['https://*/*'],()=>['text/html; charset=utf-8','<!doctype html><title>Local video</title>'+
        '<script>window.__INITIAL_STATE__='+JSON.stringify({videoData:video})+';window.__playinfo__='+JSON.stringify(playback(current))+
        '</script><div id="bilibili-player"><video muted src="data:video/mp4;base64,'+picture.toString('base64')+'"></video></div>']);
    await page.send('Page.navigate',{url:'https://www.bilibili.com/video/'+video.bvid+'?p=2'});
    await check(page,'document.querySelector("video")?.videoHeight===1080');
    const p = await panel(b,await b.tabId(video.bvid),u=>u.pathname.endsWith('/view') ? json({code:0,data:video}) : json(playback(current)));
    const options = 'document.querySelector("#cards button.track-options:not([hidden])")';
    const main = options+'.closest(".resource").querySelector(".download")';
    await check(p,'currentVideo?.cid==="71202" && '+options);
    const file = job=>fs.readFileSync(path.resolve(b.downloads,job.filename));
    const expected = cid=>[['view',cid,null],['seg.so',cid,'1']];
    async function run(start,state='done') {
        const known = await h.eval('jobViews().map(j=>j.id)');
        await start();
        const job = await until(async()=>{
            const next = (await h.eval('jobViews()')).find(j=>!known.includes(j.id));
            return next && ['done','failed','paused'].includes(next.state) && next;
        },25000);
        assert.equal(job?.state,state,JSON.stringify(job || await h.eval('jobViews()')));
        await check(p,'mediaJobs.some(j=>j.id==="'+job.id+'" && j.state==="'+state+'")');
        return job;
    }
    async function openTracks() {
        await p.eval(options+'.click()');
        await check(p,'$id("tracks-dialog").open');
    }
    async function apply() {
        await click(p,'tracks-apply');
        await check(p,'!$id("tracks-dialog").open');
    }
    const languageBoxes = 'document.querySelectorAll("#tracks-languages input[type=checkbox]")';
    const languageChecks = ()=>p.eval('Array.from('+languageBoxes+',box=>box.checked)');
    const download = ()=>run(async()=>{
        await check(p,'!'+main+'.disabled');
        await p.eval(main+'.click()');
    });
    const mediaPair = [track(current,30116),track(current,30280)].sort();
    await openTracks();
    assert.ok(await p.eval('!$id("tracks-comments").checked && !$id("tracks-subtitles").checked'));
    await click(p,'tracks-cancel');
    const regular = await download();
    assert.match(regular.filename,/\.mp4$/);
    assert.deepEqual(pictureInfo(file(regular)),{frames:720,fps:60,seconds:12});
    assert.deepEqual(requests,[]); assert.deepEqual(other,[]);
    assert.deepEqual(lookups,[]); assert.deepEqual(subtitles,[]);
    assert.deepEqual(media.splice(0).sort(),mediaPair);
    t.check('打开选项和普通下载不请求弹幕或字幕，保存原始 1080p60 MP4',true);

    await openTracks();
    await click(p,'tracks-comments'); await apply();
    assert.deepEqual(requests,[]);
    const mkv = await download();
    assert.match(mkv.filename,/\.mkv$/); verifyMKV(file(mkv),current);
    assert.deepEqual(requests.splice(0),expected(current));
    assert.deepEqual(media.splice(0).sort(),mediaPair);
    assert.equal(b.files().length,2,'one MKV, no extra subtitle file');
    t.check('P2 的 MKV 内有 H.264、AAC 和独立 ASS 滚动字幕轨道',true);

    await openTracks();
    assert.ok(await p.eval('$id("tracks-comments").checked'));
    await click(p,'tracks-comments'); // A standalone action must not apply draft changes.
    const ass = await run(()=>click(p,'tracks-ass'));
    await check(p,'!$id("tracks-dialog").open');
    assert.equal(ass.filename,regular.filename.replace(/\.mp4$/,'.ass'));
    assert.match(file(ass).toString(),/Dialogue: [^\r\n]*0:00:01\.00[^\r\n]*\\move\([^\r\n]*滚动弹幕 71202/);
    assert.deepEqual(requests.splice(0),expected(current));
    assert.deepEqual(media,[]); assert.deepEqual(other,[]);
    denied = true;
    await openTracks();
    assert.ok(await p.eval('$id("tracks-comments").checked'));
    const before = b.files(), failed = await run(()=>click(p,'tracks-ass'),'failed');
    assert.equal(failed.error,'mediaDanmakuUnavailable');
    assert.deepEqual(requests.splice(0),[['view',current,null]]);
    assert.deepEqual(b.files(),before); assert.deepEqual(media,[]);
    assert.deepEqual(lookups,[]); assert.deepEqual(subtitles,[]);
    denied = false;
    t.check('仅下载弹幕和视频同名，不读取媒体，拒绝访问时不输出空文件',true);

    await openTracks();
    await click(p,'tracks-subtitles');
    await check(p,languageBoxes+'.length===2');
    assert.deepEqual(await languageChecks(),[true,false]);
    assert.deepEqual(lookups,[current]); assert.deepEqual(subtitles,[]);
    const srt = await run(()=>p.eval('document.querySelectorAll("#tracks-languages button")[1].click()'));
    assert.equal(srt.filename,regular.filename.replace(/\.mp4$/,'.en.srt'));
    assert.match(srt.title,/English/);
    assert.match(file(srt).toString(),/00:00:01,000 --> 00:00:03,000\r?\nOne English subtitle/);
    assert.deepEqual(subtitles.splice(0),[en]); assert.deepEqual(requests,[]); assert.deepEqual(media,[]);
    t.check('只在勾选字幕后查询语言，单独下载英文 SRT 不读取音视频和弹幕',true);

    if (await p.eval('$id("tracks-dialog").open')) await click(p,'tracks-cancel');
    await openTracks();
    assert.ok(await p.eval('$id("tracks-comments").checked && !$id("tracks-subtitles").checked'));
    await click(p,'tracks-subtitles');
    await check(p,languageBoxes+'.length===2');
    await click(p,'tracks-all');
    assert.deepEqual(await languageChecks(),[true,true]);
    await apply();
    denied = true;
    const retry = await run(()=>p.eval(main+'.click()'),'failed');
    assert.equal(retry.error,'mediaDanmakuUnavailable');
    assert.deepEqual(subtitles.splice(0).sort(),[zh,en]); assert.deepEqual(requests.splice(0),[['view',current,null]]);
    denied = false;
    // Simulate expired media URLs in the retained task after the card refreshed.
    await call(h,id=>{ for (const file of jobs.get(id).request.files) file.url += '?expired'; },retry.id);
    await openTracks();
    await check(p,languageBoxes+'.length===2');
    await click(p,'tracks-comments'); await click(p,'tracks-subtitles'); await apply();
    const retryButton = 'document.querySelector(\'[data-job-id="'+retry.id+'"] button\')';
    await check(p,retryButton+'?.textContent===i18n.retryDownload');
    await p.eval(retryButton+'.click()');
    const all = await until(async()=>{
        const job = await call(h,id=>jobViews().find(j=>j.id===id),retry.id);
        return job?.state==='done' && job;
    },25000);
    assert.ok(all,JSON.stringify(await h.eval('jobViews()')));
    assert.match(all.filename,/\.mkv$/); verifyMKV(file(all),current,lines);
    assert.deepEqual(subtitles.splice(0).sort(),[zh,en]); assert.deepEqual(requests.splice(0),expected(current));
    assert.deepEqual(media.splice(0).sort(),mediaPair);
    t.check('全选字幕后重试使用最新媒体地址，保留双语字幕和弹幕三条独立轨道，越界字幕不延长视频',true);

    await openTracks();
    assert.ok(await p.eval('!$id("tracks-comments").checked && !$id("tracks-subtitles").checked'));
    await click(p,'tracks-subtitles');
    await check(p,languageBoxes+'.length===2');
    assert.deepEqual(await languageChecks(),[true,false]);
    await apply();
    const only = await download();
    assert.match(only.filename,/\.mkv$/); verifyMKV(file(only),null,[lines[0]]);
    assert.deepEqual(subtitles.splice(0),[zh]); assert.ok(lookups.splice(0).every(cid=>cid===current));
    assert.deepEqual(requests,[]); assert.deepEqual(media.splice(0).sort(),mediaPair);
    assert.ok(other.splice(0).every(path=>path==='/x/web-interface/nav'));
    t.check('仅选中文字幕时，MKV 不含弹幕或未选语言，且不读取对应内容',true);

    clipping = true;
    const openClip = async ()=>{
        await p.eval(options+'.closest(".resource").querySelector(".open-clip").click()');
        await check(p,'$id("clip-dialog").open && !$id("clip-tracks").hidden');
        assert.ok(await p.eval('!$id("clip-comments").checked && !$id("clip-subtitles").checked'));
    };
    await openClip();
    await input(p,'clip-start','5.34'); await input(p,'clip-end','7.15');
    await click(p,'clip-comments'); await click(p,'clip-subtitles');
    await check(p,'$id("clip-languages").children.length===2');
    await click(p,'clip-all');
    const clipped = await run(()=>click(p,'clip-save'));
    assert.match(clipped.filename,/\[00-05\.34_00-07\.15\]\.mkv$/);
    verifyClip(file(clipped));
    assert.deepEqual(requests.splice(0),expected(current));
    assert.deepEqual(subtitles.splice(0).sort(),[zh,en]); media.length = lookups.length = 0;
    t.check('从 5.34 秒截取实际回退至 5 秒，核对成品中的原始音视频包、跨边界双语字幕和半途弹幕',true);

    expired = true;
    await openClip();
    await input(p,'clip-start','5.34'); await input(p,'clip-end','7.15');
    await click(p,'clip-comments');
    const interrupted = await run(()=>click(p,'clip-save'),'failed');
    assert.equal(interrupted.sourceFailure.status,403);
    assert.equal(interrupted.bytes,sound.length);
    media.length = 0;
    // Only the player has a renewed signature. The old card still points at
    // the expired URL and the first variant in the player's DASH list differs.
    const refreshed = playback(current);
    refreshed.data.dash.video[0].baseUrl = renewed;
    refreshed.data.dash.video.unshift({id:80,baseUrl:track(current,30080),codecs:'avc1',height:1080});
    await call(page,data=>{window.__playinfo__=data;},refreshed);
    const retryClip = 'document.querySelector(\'[data-job-id="'+interrupted.id+'"] button\')';
    await check(p,retryClip+'?.textContent===i18n.retryDownload');
    await p.eval(retryClip+'.click()');
    const resumed = await until(()=>call(h,id=>jobViews().find(j=>j.id===id && j.state==='done'),interrupted.id),15000);
    assert.ok(resumed,JSON.stringify({media,jobs:await h.eval('jobViews()')}));
    assert.deepEqual(media.splice(0),[renewed]);
    assert.ok(file(resumed).includes(comment(current)));
    // A background scan may retain both variants for the next clip. Exercise
    // that path deliberately and restore the original player manifest.
    await p.eval('scanVideo(tabId,frames.get(0),generation)');
    await check(p,'videoSources.some(s=>s.url.includes("30080.m4s"))');
    await call(page,data=>{window.__playinfo__=data;},playback(current));
    expired = false;
    await p.eval('scanVideo(tabId,frames.get(0),generation)');
    await check(p,'!renderTimer');
    t.check('从片段卡片重试时使用播放器里同一档的新地址，复用已完成的音轨',true);

    await openClip();
    await input(p,'clip-start','10');
    await click(p,'clip-subtitles');
    await check(p,'$id("clip-languages").children.length===2');
    await click(p,'clip-all');
    // Hold real cleanup in flight. During this interval another sidebar can
    // request a snapshot, even if the final notification has not been sent.
    await h.eval(`{
        const original = discard;
        discard = async (...args)=>{
            discard = original;
            await new Promise(resolve=>{ window.finishClipCleanup = resolve; });
            return original(...args);
        };
    }`);
    const empty = await run(async()=>{
        await click(p,'clip-save');
        await check(h,'!!window.finishClipCleanup');
        const pending = (await h.eval('jobViews()')).find(j=>j.clip?.start===10);
        await h.eval('finishClipCleanup(); delete window.finishClipCleanup');
        assert.ok(pending?.bytes>0 && pending.state!=='failed' && !pending.canRetry,JSON.stringify(pending));
    },'failed');
    assert.equal(empty.error,'mediaClipNoSubtitles');
    assert.ok(!empty.canRetry && empty.bytes===0);
    assert.ok(await call(h,async id=>!(await Array.fromAsync(root.keys())).includes(id),empty.id));
    await call(p,id=>mediaCommand('clear',{id}),empty.id);
    await openClip();
    await input(p,'clip-start','10');
    await click(p,'clip-comments');
    const none = await run(()=>click(p,'clip-save'),'failed');
    assert.equal(none.error,'mediaClipNoDanmaku');
    assert.ok(!none.canRetry && none.bytes===0);
    assert.ok(await call(h,async id=>!(await Array.fromAsync(root.keys())).includes(id),none.id));
    await call(p,id=>mediaCommand('clear',{id}),none.id);
    requests.length = subtitles.length = media.length = lookups.length = 0;
    clipping = false;
    t.check('选中轨道在片段内没有内容时给出单独提示，不写空轨道或保留临时文件',true);

    const batch = ({ass,comments,languages})=>run(async()=>{
        await click(p,'bili-entry');
        await check(p,'document.querySelectorAll("#bili-rows .episode-row").length===2');
        await click(p,'bili-adjust');
        assert.ok(await p.eval('!$id("bili-mode").querySelector("option[value=mkv]")'));
        const mode = ass ? 'ass' : 'full';
        await input(p,'bili-mode',mode,'change');
        await check(p,'$id("bili-mode").value==="'+mode+'"');
        await click(p,'bili-all');
        if (!ass) for (const [id,on] of [['bili-comments',comments],['bili-subtitles',languages]]) {
            if ((await call(p,id=>$id(id).checked,id))!==!!on) await click(p,id);
        }
        assert.deepEqual([lookups,subtitles,requests,media],[[],[],[],[]],'no requests before choosing languages or starting');
        if (languages==='en') {
            await click(p,'bili-choose-languages');
            await check(p,'$id("bili-languages-all").checked && document.querySelectorAll("#bili-language-list input:checked").length===2');
            assert.deepEqual(lookups,[pages[0].cid],'preview only the first selected part');
            await p.eval('document.querySelector("#bili-language-list input[value=zh-cn i]").click()');
            await check(p,'$id("bili-languages-all").indeterminate && !$id("bili-start").disabled');
            assert.deepEqual([subtitles,requests,media],[[],[],[]]);
        }
        await click(p,'bili-start');
    });
    const pairs = pages.flatMap(({cid})=>[track(cid,30116),track(cid,30280)]).sort();
    for (const options of [{ass:true},{comments:true},{languages:'all'},{comments:true,languages:'all'},{comments:true,languages:'en'}]) {
        const {ass,comments,languages} = options;
        missingEnglish = languages==='en';
        const result = await batch(options), mode = ass ? 'ass' : 'mkv';
        assert.equal(result.mode,mode);
        assert.deepEqual(result.rows.map(row=>row.state),['done','done'],JSON.stringify(result.rows));
        assert.deepEqual(requests.splice(0),ass || comments ? pages.flatMap(({cid})=>expected(cid)) : []);
        assert.deepEqual(media.splice(0).sort(),ass ? [] : pairs);
        assert.deepEqual([...new Set(lookups.splice(0))],languages ? pages.map(page=>page.cid) : []);
        const chosen = !languages ? [[],[]] : missingEnglish ? [[1],[]] : [[0,1],[0,1]];
        assert.deepEqual(subtitles.splice(0).sort(),chosen.flatMap((indices,i)=>indices.map(n=>captions[i][n].id_str)).sort());
        for (const [i,row] of result.rows.entries()) {
            const {cid,part} = pages[i], bytes = file(row);
            assert.ok(path.basename(row.filename).startsWith('00'+(i+1)+' - '));
            assert.match(row.filename,new RegExp(part+'(?: \\(\\d+\\))?\\.'+mode+'$'));
            if (ass) assert.ok(bytes.includes(comment(cid)));
            else verifyMKV(bytes,comments ? cid : null,chosen[i].map(n=>pageLines[i][n]));
            assert.ok(!bytes.includes(comment(pages[1-i].cid)));
            if (missingEnglish && i===1) assert.equal(row.notice,'batchNoSubtitles');
            else assert.ok(!row.notice);
        }
        if (ass) assert.deepEqual(other,[]);
        if (missingEnglish) {
            await click(p,'downloads-toggle');
            const entry = 'document.querySelector("#downloads-history .download-entry[data-id='+result.id+']")';
            await checkAllHistory(p,'!!'+entry);
            await p.eval(entry+'.querySelector("summary").click()');
            await check(p,entry+'.querySelectorAll(".download-child")[1]?.innerText.includes(i18n.batchNoSubtitles)');
            await click(p,'downloads-toggle');
        }
    }
    t.check('选集可单独保存 ASS，或分别勾选字幕与弹幕，默认按每集自己的编号和语言下载',true);
    t.check('只选英文时，缺少英文的 P2 在下载记录中提示未匹配字幕，仍保存该集音视频和弹幕',true);
    emptyComments = true;
    const fallback = await batch({comments:true,languages:'saved'});
    assert.deepEqual(fallback.rows.map(r=>[r.state,r.notice]),[['done','batchNoDanmaku'],['done','batchMissingTracks']]);
    verifyMKV(file(fallback.rows[0]),null,[pageLines[0][1]]);
    assert.match(fallback.rows[1].filename,/\.mp4$/);
    assert.deepEqual(pictureInfo(file(fallback.rows[1])),{frames:720,fps:60,seconds:12});
    await check(h,'Array.fromAsync(root.keys()).then(names=>!names.length)');
    assert.deepEqual([...p.errors,...h.errors],[]);
    t.check('沿用上次的英语偏好，无弹幕时保留字幕，两者都缺失时保留普通视频，临时目录已清理',true);
});
