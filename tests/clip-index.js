'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {launch,serve,send,html,test,until} = require('./lib/harness');
const {call,panel,host} = require('./lib/bili-batch');
const {verifyClip} = require('./lib/clip-mkv');
const {track,decode} = require('./lib/clip-fixtures');

// All picture fragments in the fixture begin with IDRs, as signalled by SAP=1.
function indexedFile(source,version) {
    const header = version === 0 ? 32 : 40;
    const index = Buffer.alloc(header + 12*source.segments.length);
    index.writeUInt32BE(index.length); index.write('sidx',4); index[8]=version;
    index.writeUInt32BE(1,12); index.writeUInt32BE(source.scale,16);
    index.writeUInt16BE(source.segments.length,header-2);
    const mediaRanges = [];
    let offset=source.init.length+index.length;
    source.segments.forEach(({bytes,duration},i)=>{
        const at=header+12*i;
        index.writeUInt32BE(bytes.length,at);
        index.writeUInt32BE(duration,at+4);
        index.writeUInt32BE(0x90000000,at+8);
        mediaRanges.push({offset,length:bytes.length}); offset+=bytes.length;
    });
    return {bytes:Buffer.concat([source.init,index,...source.segments.map(s=>s.bytes)]),mediaRanges,
        initRange:{offset:0,length:source.init.length},indexRange:{offset:source.init.length,length:index.length}};
}
const rangeText = ({offset,length}) => offset+'-'+(offset+length-1);
function manifest(files) {
    const set = (name,type,codecs,attributes) => '<AdaptationSet mimeType="'+type+'/mp4">'+
        '<Representation id="'+name+'" codecs="'+codecs+'" bandwidth="128000" '+attributes+'><BaseURL>'+name+'.mp4</BaseURL>'+
        '<SegmentBase indexRange="'+rangeText(files[name].indexRange)+'"><Initialization range="'+rangeText(files[name].initRange)+
        '"/></SegmentBase></Representation></AdaptationSet>';
    return '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT12S" minBufferTime="PT1S">'+
        '<Period start="PT0S">'+set('v','video','avc1.4d402a','width="1920" height="1080"')+
        set('a','audio','mp4a.40.2','')+'</Period></MPD>';
}
test('通过 SIDX 读取分轨文件的字节区间，服务器拒绝后回退',async t=>{
    const files={v:indexedFile(track('picture',15360,184320),0),a:indexedFile(track('sound',48000,577024),1)};
    let rejectMediaRanges=false;
    const site=await serve((req,res,u)=>{
        if (u.pathname==='/watch') return html(res,'Indexed media');
        if (u.pathname==='/index.mpd') {
            send(req,res,Buffer.from(manifest(files)),'application/dash+xml'); return true;
        }
        const name=/^\/([av])\.mp4$/.exec(u.pathname)?.[1];
        if (!name) return;
        const file=files[name], isIndex=req.headers.range==='bytes='+rangeText(file.indexRange);
        if (!isIndex && u.searchParams.get('expired')===name) {
            res.writeHead(403); res.end(); return true;
        }
        const incoming=rejectMediaRanges && !isIndex ? {headers:{}} : req;
        const revision=u.searchParams.has('updated') ? '2' : '1';
        send(incoming,res,file.bytes,name==='v' ? 'video/mp4' : 'audio/mp4',{'ETag':'"clip-index-'+name+revision+'"'});
        return true;
    });
    t.defer(site.close);
    const browser=await launch({offline:true});t.defer(browser.close);
    const page=await browser.open(site.origin+'/watch'),tabId=await browser.tabId('/watch'),p=await panel(browser,tabId);
    const h=await host(browser);
    await h.eval(`window.reads=[0,0];
        BiliDanmaku.read=async()=>{reads[0]++;return [{time:1000,mode:1,text:'滚动弹幕'}]};
        BiliSubtitles.read=async()=>{reads[1]++;return [
            {title:'简体中文',language:'chi',cues:[{start:4900,end:5500,text:'跨起点'},{start:6620,end:8000,text:'跨终点'}]},
            {title:'English',language:'eng',cues:[{start:5740,end:6390,text:'English line'}]}]};
        window.codec=runCodec;window.misses=0;window.attempts=[];
        runCodec=(message,signal)=>{
            attempts.push(message.clip.strategy);
            if (misses>0) { misses--;return Promise.reject(new Error('mediaClipKeyUnavailable')); }
            return codec(message,signal);
        };true`);
    const direct=['v','a'].map(name=>({url:site.origin+'/'+name+'.mp4',kind:name==='v'?'video':'audio',ext:'mp4',
        initRange:files[name].initRange,indexRange:files[name].indexRange}));
    const mkv={mode:'mkv',danmaku:{cid:'753'},subtitles:{cid:'753',ids:['1','2']},clipPlayerClock:true};
    const requestFor=key=>({tabId,windowId:1,key,title:key,mode:'full',duration:12,clip:{start:5.34,end:7.15},
        files:direct,saveAs:false,destination:{path:'clips'}});
    const finish=id=>until(async()=>{
        const state=(await p.eval('mediaCommand("list")')).find(row=>row.id===id);
        return ['done','failed'].includes(state?.state) && state;
    },35000);
    for (const source of ['dash','indexed','ignored','mkv','mkv-ignored']) {
        rejectMediaRanges=source.endsWith('ignored');
        const seen=site.log.length;
        const request=requestFor(source);
        if (source==='dash') request.files=[{kind:'video',playlist:'dash',url:site.origin+'/index.mpd'}];
        if (source.startsWith('mkv')) Object.assign(request,mkv);
        await h.eval('reads=[0,0]');
        const job=await call(p,request=>mediaCommand('start',{request}),request);
        const finished=await finish(job.id);
        assert.equal(finished?.state,'done',JSON.stringify(finished || job));
        assert.equal(finished.clipStrategy,rejectMediaRanges ? 'full' : 'segments');
        for (const name of ['v','a']) {
            const gets=site.log.slice(seen).filter(r=>r.path==='/'+name+'.mp4').map(r=>r.headers.range);
            const file=files[name], first=name==='v' ? 9 : 8;
            assert.ok(gets.includes('bytes='+rangeText(file.indexRange)),name+' read its index');
            if (rejectMediaRanges) {
                assert.ok(gets.includes(undefined),name+' restarted as a whole-file request');
            } else {
                const ranges=[file.indexRange,file.initRange,...file.mediaRanges.slice(first,first+6)];
                assert.deepEqual(gets.sort(),ranges.map(r=>'bytes='+rangeText(r)).sort(),source+' '+name);
            }
        }
        const [item]=await call(p,id=>chrome.downloads.search({id}),finished.fileId);
        if (request.mode==='mkv') {
            verifyClip(fs.readFileSync(item.filename));
            const reads=await h.eval('reads');
            t.check(rejectMediaRanges ? '服务器忽略分段时整片回退，只读取一次弹幕和字幕并与音画同步' :
                '仅取索引分片，弹幕和双语字幕使用原片时间轴',reads[0]===1 && reads[1]===1,reads);
            continue;
        }
        const [width,height,duration]=await call(page,decode,fs.readFileSync(item.filename).toString('base64'));
        assert.deepEqual([width,height],[1920,1080]); assert.ok(duration>=1.8 && duration<=2.24,String(duration));
        t.check(source==='dash' ? '从 DASH SegmentBase 找到 SIDX，按真实音视频分片字节范围下载并解码' :
            rejectMediaRanges ? '索引返回 206、后续 Range 返回 200 时，任务回退整文件并正确保存和解码片段' :
            '独立分轨文件使用明示初始化和索引区间，跳过两轨其余字节',true);
    }
    for (const [expired,query] of [['a','fresh'],['v','fresh'],['a','updated'],['v','preroll'],['a','ignored']]) {
        rejectMediaRanges=false;
        await h.eval('reads=[0,0];attempts=[]');
        const request={...requestFor('retry-'+expired+'-'+query),...mkv};
        const signed=query=>({...request,files:direct.map(f=>({...f,url:f.url+'?'+query}))});
        const original=signed('expired='+expired);
        const job=await call(p,request=>mediaCommand('start',{request}),original);
        const failed=await finish(job.id);
        assert.equal(failed?.state,'failed',JSON.stringify(failed));
        assert.equal(failed.sourceFailure.status,403);
        assert.ok(failed.canRetry && failed.clipStrategy==='segments' && failed.bytes>0 && failed.bytes<failed.total);
        const seen=site.log.length;
        rejectMediaRanges=query==='ignored';
        if (query==='preroll') await h.eval('misses=2');
        const retry=signed(query);
        // The player may still be reporting the failed URL after a fresh network capture.
        if (expired==='v') retry.files.forEach((file,i)=>{file.playerSource=original.files[i];});
        await call(p,(id,request)=>mediaCommand('retry',{id,request}),job.id,retry);
        const done=await finish(job.id);
        assert.equal(done?.state,'done',JSON.stringify(done));
        const gets=site.log.slice(seen).filter(r=>r.path.includes('.mp4'));
        verifyClip(fs.readFileSync(done.filename));
        assert.ok(gets.every(r=>r.path.endsWith('?'+query)));
        assert.deepEqual(await h.eval('reads'),[2,2],'one lookup per explicit attempt, including all internal fallbacks');
        if (query==='preroll') {
            assert.deepEqual(await h.eval('attempts'),['segments','segments','prefix']);
            assert.equal(done.clipStrategy,'prefix');
            assert.ok(gets.every(r=>r.headers.range));
            t.check('重试后关键帧不足，扩大前卷再从头读取时复用本次弹幕与字幕',true);
            continue;
        }
        if (rejectMediaRanges) {
            assert.equal(done.clipStrategy,'full');
            assert.deepEqual(gets.filter(r=>!r.headers.range).map(r=>r.path).sort(),['/a.mp4?ignored','/v.mp4?ignored']);
            t.check('重试后服务器忽略区间请求，丢弃暂存分段并让两轨一起回退',true);
            continue;
        }
        assert.equal(done.clipStrategy,'segments');
        assert.equal(done.total,failed.total);
        for (const name of ['a','v']) {
            const file=files[name], first=name==='v' ? 9 : 8;
            const expected=[file.indexRange];
            if (name===expired || query==='updated') expected.push(file.initRange,...file.mediaRanges.slice(first,first+6));
            const actual=gets.filter(r=>r.path==='/'+name+'.mp4?'+query).map(r=>r.headers.range);
            assert.deepEqual(actual.sort(),expected.map(r=>'bytes='+rangeText(r)).sort(),name+' '+query);
        }
        t.check(query==='updated' ? '刷新地址发现版本变化时，丢弃旧片段并重新按索引取两轨' :
            (expired==='a' ? '音轨' : '视频轨')+' 403 后从卡片刷新地址重试，复用已完成的轨道且总大小正确',true);
    }
    assert.deepEqual(await h.eval('Array.fromAsync(root.keys())'),[]);
});
