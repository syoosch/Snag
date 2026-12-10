'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,serve,send,html,fixture,test,until} = require('./lib/harness');
const {call,panel} = require('./lib/bili-batch');
const {boxes,pictureInfo,videoCodec} = require('./lib/mp4');
const {track,tracks,child,sampleTime,decode} = require('./lib/clip-fixtures');

function hls(name,track,clock) {
    return ['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-TARGETDURATION:1','#EXT-X-MAP:URI="'+name+'/init"',
        ...(clock ? ['#EXT-X-PROGRAM-DATE-TIME:'+clock] : []),
        ...track.segments.map((s,i)=>'#EXTINF:'+s.duration/track.scale+',\n'+name+'/'+i),'#EXT-X-ENDLIST'].join('\n');
}
function dash(name,type,codecs,track) {
    const timeline = track.segments.map(s=>'<S t="'+s.start+'" d="'+s.duration+'"/>').join('');
    return '<AdaptationSet mimeType="'+type+'/mp4"><Representation id="'+name+'" bandwidth="128000" codecs="'+codecs+'"'+
        (type==='video' ? ' width="1920" height="1080" frameRate="60"' : '')+'><SegmentTemplate timescale="'+track.scale+
        '" startNumber="0" initialization="'+name+'/init" media="'+name+'/$Number$"><SegmentTimeline>'+timeline+
        '</SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>';
}

test('点播片段按时间请求 HLS/DASH，下载成品可解码',async t=>{
    const video = track('picture',15360,184320), audio = track('sound',48000,577024);
    // One IDR every 15 s, packaged as one-second fragments (8 fps, no B frames).
    const atoms=boxes(fixture('clip-long-gop.m4s'));
    const long={scale:1,init:Buffer.concat(atoms.slice(0,2).map(b=>b.data)),segments:[]};
    for (let i=2;atoms[i]?.name==='moof';i+=2) {
        long.segments.push({duration:1,bytes:Buffer.concat([atoms[i].data,atoms[i+1].data])});
    }
    const delay=1.024, packed=Buffer.concat([video.init,...video.segments.map(s=>s.bytes)]);
    const delayed = audio.segments.map(s=>{
        const bytes=Buffer.from(s.bytes);
        child(child(boxes(bytes)[0],'traf'),'tfdt').data.writeBigUInt64BE(BigInt(s.start+delay*audio.scale),12);
        return bytes;
    });
    const site = await serve((req,res,u)=>{
        if (u.pathname==='/watch') return html(res,'Clip fixture');
        if (u.pathname==='/clip.mpd' || u.pathname==='/offset.mpd') {
            const offset=u.pathname==='/offset.mpd';
            const sound=offset ? {...audio,segments:audio.segments.map(s=>({...s,start:s.start+delay*audio.scale}))} : audio;
            const mpd='<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT12S" minBufferTime="PT1S"><Period start="PT0S">'+
                dash('v','video','avc1.4d402a',video)+dash(offset?'d':'a','audio','mp4a.40.2',sound)+'</Period></MPD>';
            send(req,res,Buffer.from(mpd),'application/dash+xml'); return true;
        }
        if (u.pathname==='/packed.mp4') {
            res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':packed.length});
            res.end(packed); return true;
        }
        if (u.pathname.endsWith('.m3u8')) {
            const leaf=u.pathname.slice(1,-5);
            let body;
            if (leaf==='long') body=hls('l',long);
            else if (leaf==='packed') {
                let offset=video.init.length;
                body=['#EXTM3U','#EXT-X-MAP:URI="packed.mp4",BYTERANGE="'+offset+'@0"',...video.segments.map(s=>{
                    const row='#EXTINF:'+s.duration/video.scale+',\n#EXT-X-BYTERANGE:'+s.bytes.length+'@'+offset+'\npacked.mp4';
                    offset+=s.bytes.length; return row;
                }),'#EXT-X-ENDLIST'].join('\n');
            } else if (['clip','pdt','unanchored'].includes(leaf)) {
                const videoLeaf=leaf==='pdt' ? 'pv' : 'v';
                const audioLeaf=leaf==='pdt' ? 'pd' : leaf==='unanchored' ? 'd' : 'a';
                body='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="Sound",DEFAULT=YES,URI="'+audioLeaf+'.m3u8"\n'+
                    '#EXT-X-STREAM-INF:BANDWIDTH=128000,RESOLUTION=1920x1080,CODECS="avc1.4d402a,mp4a.40.2",AUDIO="main"\n'+videoLeaf+'.m3u8';
            } else {
                const trackName=leaf.slice(-1);
                const clock=leaf==='pv' ? '2020-01-01T00:00:00.000Z' : leaf==='pd' ? '2020-01-01T00:00:01.024Z' : undefined;
                body=hls(trackName,trackName==='v' ? video : audio,clock);
            }
            send(req,res,Buffer.from(body),'application/vnd.apple.mpegurl'); return true;
        }
        const match=/^\/([avdl])\/(init|\d+)$/.exec(u.pathname);
        if (match) {
            const source=match[1]==='v' ? video : match[1]==='l' ? long : audio;
            const i=Number(match[2]);
            const bytes=match[2]==='init' ? source.init : match[1]==='d' ? delayed[i] : source.segments[i].bytes;
            send(req,res,bytes,source===audio ? 'audio/mp4' : 'video/mp4');
            return true;
        }
    });
    t.defer(site.close);
    const browser=await launch({offline:true}); t.defer(browser.close);
    const page=await browser.open(site.origin+'/watch');
    const id=await browser.tabId('/watch'), p=await panel(browser,id);
    const fallback=await call(p,async base=>{
        const url=base+'/source.m3u8', clip={start:1.1,end:2.2};
        const request={files:[{url,kind:'video',playlist:'hls'}],mode:'full',clip};
        const leaf='#EXTM3U\n#EXT-X-MAP:URI="header"\n#EXTINF:1,\none\n#EXTINF:1,\ntwo\n#EXTINF:1,\nthree\n#EXTINF:1,\nfour\n';
        const result=async(text,override)=>MediaSources.plan({...request,...override},()=>({url,text}));
        const unsafe=await result(leaf.replace('two\n','two\n#EXT-X-DISCONTINUITY\n')+'#EXT-X-ENDLIST');
        const forced=await result(leaf+'#EXT-X-ENDLIST',{forceFullClip:true});
        const unknown=await result(leaf.replace('#EXTINF:1,\ntwo','two')+'#EXT-X-ENDLIST');
        const error=async(fn)=>{try{await fn();}catch(e){return e.message;}};
        const invalid=await error(()=>result(leaf+'#EXT-X-ENDLIST',{clip:{start:4.1,end:null}}));
        const live=await error(()=>result(leaf));
        return [unsafe,forced,unknown].map(x=>[x.clip.strategy,x.tracks[0].parts.length]).concat([invalid,live]);
    },site.origin);
    assert.deepEqual(fallback,[['full',5],['full',5],['full',5],'mediaClipInvalid','mediaLive']);
    t.check('不连续、时长不足及强制回退保留完整输入，已知越界和直播清单拒绝截取',true);
    const period=await call(p,async base=>{
        await new Promise((resolve,reject)=>{
            const script=document.createElement('script');
            script.onload=resolve; script.onerror=reject; script.src=chrome.runtime.getURL('lib/mpd-parser.min.js');
            document.head.append(script);
        });
        const url=base+'/shift.mpd';
        const head='<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT6S"><Period start="PT2S" duration="PT4S"><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1000" codecs="avc1.42e01e"><BaseURL>movie.mp4</BaseURL>';
        const foot='</Representation></AdaptationSet></Period></MPD>';
        const request={files:[{url,kind:'video',playlist:'dash'}],mode:'video',clip:{start:4.25,end:5.25}};
        const plans=[];
        for (const body of ['<SegmentList duration="1">'+[0,1,2,3].map(n=>'<SegmentURL media="'+n+'.m4s"/>').join('')+'</SegmentList>',
            '<SegmentTemplate timescale="100" presentationTimeOffset="800" initialization="init" startNumber="0" media="$Number$.m4s"><SegmentTimeline><S t="800" d="100" r="3"/></SegmentTimeline></SegmentTemplate>',
            '<SegmentBase indexRange="70-120" timescale="100" presentationTimeOffset="800"><Initialization range="0-69"/></SegmentBase>']) {
            const plan=await MediaSources.plan(request,async()=>({text:head+body+foot,url}));
            const {strategy,offsets,fullOffsets,clockShifts}=plan.clip;
            plans.push([strategy,offsets,fullOffsets ?? null,clockShifts ?? null,plan.tracks[0].parts.filter(p=>!p.init).map(p=>new URL(p.url).pathname)]);
        }
        return plans;
    },site.origin);
    const sparse=['segments',[3],[2],null,['/1.m4s','/2.m4s','/3.m4s']];
    assert.deepEqual(period,[sparse,sparse,['full',[0],null,[-6],['/movie.mp4']]]);
    t.check('DASH SegmentTemplate 和 SegmentList 使用 Period 时间，SegmentBase 非零时钟移位保守回退',true);

    async function save(name,playlist,filename,mode='full',clip={start:5.34,end:7.15}) {
        const request={tabId:id,windowId:1,key:name,title:name,mode,clip,
            files:[{kind:'video',playlist,url:site.origin+'/'+filename}],destination:{path:'clips'},saveAs:false};
        const job=await call(p,request=>mediaCommand('start',{request}),request);
        const finished=await until(async()=>{
            const item=(await p.eval('mediaCommand("list")')).find(j=>j.id===job.id);
            return ['done','failed'].includes(item?.state) && item;
        },35000);
        assert.equal(finished?.state,'done',JSON.stringify({job:finished || job,lastRequests:site.log.slice(-50).map(r=>r.path)}));
        const item=(await call(p,fileId=>chrome.downloads.search({id:fileId}),finished.fileId))[0];
        assert.equal(path.extname(item.filename),mode==='audio' ? '.m4a' : '.mp4');
        return {output:fs.readFileSync(item.filename),strategy:finished.clipStrategy};
    }
    for (const [playlist,ext] of [['hls','m3u8'],['dash','mpd']]) {
        const before=site.log.length;
        const {output,strategy}=await save(playlist,playlist,'clip.'+ext);
        assert.equal(strategy,'segments');
        const requests=site.log.slice(before).map(r=>r.path).filter(p=>/^\/[av]\//.test(p)).sort();
        const expected=['/v/init','/a/init',...Array.from({length:6},(_,i)=>'/v/'+(9+i)),...Array.from({length:6},(_,i)=>'/a/'+(8+i))];
        assert.deepEqual(requests,expected.sort(),playlist+' should only fetch the clip with a preceding sync segment');
        assert.equal(videoCodec(output),'avc1');
        const info=pictureInfo(output);
        // The latest keyframe before 5.34 is at 5.0, with 1/60 s per video frame.
        assert.ok(info.seconds>=1.80 && info.seconds<=2.20,JSON.stringify(info));
        const [width,height,seconds]=await call(page,decode,output.toString('base64'));
        assert.deepEqual([width,height],[1920,1080]); assert.ok(seconds>=1.80 && seconds<=2.24,String(seconds));
        t.check(playlist.toUpperCase()+' 只读取初始化段及两轨对应的中间区间，保存的双轨视频能解码到末尾',true);
    }
    for (const name of ['pdt','unanchored']) {
        const before=site.log.length, {output,strategy}=await save(name,'hls',name+'.m3u8');
        assert.equal(strategy,name==='pdt' ? 'segments' : 'full');
        const soundRequests=site.log.slice(before).map(r=>r.path).filter(p=>p.startsWith('/d/')).sort();
        if (name==='pdt') assert.deepEqual(soundRequests,['/d/init',...Array.from({length:6},(_,i)=>'/d/'+(6+i))].sort());
        const out=tracks(output);
        const pictureTime=sampleTime(video,out.vide.first,5), audioTime=sampleTime(audio,out.soun.first,5-delay);
        assert.ok(Math.abs(pictureTime-audioTime-delay)<0.025,JSON.stringify({pictureTime,audioTime,delay}));
        t.check(name==='pdt' ? 'HLS 双轨按各自绝对时钟选片并保留源音频延迟' : '无共同时钟的 HLS 音轨偏移过大时重取整轨，原始声音延迟得到保留',true);
    }
    for (const [playlist,filename] of [['hls','pdt.m3u8'],['dash','offset.mpd']]) {
        const before=site.log.length;
        const audioOnly=await save('sound-'+playlist,playlist,filename,'audio');
        assert.equal(audioOnly.strategy,'segments');
        assert.ok(site.log.slice(before).every(r=>!r.path.startsWith('/v/')));
        const out=tracks(audioOnly.output), expected=5.34-delay;
        assert.deepEqual(Object.keys(out),['soun']);
        assert.ok(Math.abs(sampleTime(audio,out.soun.first,expected)-expected)<0.025);
        t.check(playlist.toUpperCase()+' 仅音频在影片时间轴上对齐，未请求任何画面媒体',true);
    }
    const before=site.log.length, {strategy}=await save('packed','hls','packed.m3u8','video');
    assert.equal(strategy,'full');
    const ranges=site.log.slice(before).filter(r=>r.path==='/packed.mp4').map(r=>r.headers.range);
    assert.ok(ranges.includes('bytes=0-'+(video.init.length-1)));
    assert.equal(ranges.at(-1),'bytes=0-'+(packed.length-1));
    assert.ok(ranges.length<=5);
    t.check('HLS 单文件字节范围未被服务器接受时，仅需一次连续全片读取',true);
    const mark=site.log.length, extended=await save('long','hls','long.m3u8','video',{start:13.34,end:14.45});
    assert.equal(extended.strategy,'prefix');
    const media=site.log.slice(mark).map(r=>/^\/l\/(\d+)$/.exec(r.path)).filter(Boolean).map(r=>Number(r[1]));
    assert.equal(Math.min(...media),0);
    assert.equal(Math.max(...media),14);
    const [w,h,seconds]=await call(page,decode,extended.output.toString('base64'));
    assert.deepEqual([w,h],[64,48]); assert.ok(seconds>=14.4 && seconds<14.61,String(seconds));
    t.check('长 GOP 找不到起点关键帧时扩展至源头，终点后九个分片没有请求，成品可解码',true);
});
