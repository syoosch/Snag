'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch,serve,html,fixture,test,until} = require('./lib/harness');
const {call,panel,host} = require('./lib/bili-batch');
const {blocks} = require('./lib/clip-mkv');
const {boxes} = require('./lib/mp4');
const {track,decode,child,tracks,sampleTime} = require('./lib/clip-fixtures');

function retime(source,delay,scale=source.scale) {
    const init=Buffer.from(source.init);
    const moov=boxes(init).find(b=>b.name==='moov');
    child(child(child(moov,'trak'),'mdia'),'mdhd').data.writeUInt32BE(scale,20);
    const buffers=source.segments.map(s=>{
        const bytes=Buffer.from(s.bytes), traf=child(boxes(bytes)[0],'traf');
        const header=child(traf,'tfhd').data;
        header.writeUInt32BE(header.readUInt32BE(16)*scale/source.scale,16);
        child(traf,'tfdt').data.writeBigUInt64BE(BigInt(s.start*scale/source.scale+delay*scale),12);
        return bytes;
    });
    return Buffer.concat([init,...buffers]);
}

// Move the fixture's half-second keyframes onto fractional presentation clocks.
// Read the actual Matroska blocks: an empty track still has a valid stream header.
async function boundaryClip(h,base,key,offset,onlyOpening=false,picture='picture') {
    const at=Math.round((key+offset)*1000);
    const data=await call(h,async (base,at,offset,onlyOpening,picture)=>{
        const inputs=await Promise.all([picture,'sound'].map(async name=>(await fetch(base+'/'+name)).blob()));
        const output=await root.getFileHandle('boundary.mkv',{create:true});
        try {
            const comments=[{time:at-3000,mode:1,text:'forward'},{time:at-1800,mode:6,text:'reverse'},
                {time:at-1000,mode:5,text:'fixed'}];
            const cues=[{start:at-370,end:at+350,text:'opening'}];
            if (!onlyOpening) {
                comments.push({time:at+717,mode:4,text:'middle'});
                cues.push({start:at+717,end:at+2400,text:'later'});
            }
            await runCodec({inputs,output,mode:'mkv',paired:true,comments,danmaku:{title:'Comments'},
                subtitles:[{title:'English',language:'eng',cues}],
                clip:{start:at/1000+0.22,end:at/1000+1.9,duration:12,strategy:'full',fullOffsets:[offset,offset]}},
                new AbortController().signal);
            const bytes=new Uint8Array(await (await output.getFile()).arrayBuffer());
            return btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(''));
        } finally { await root.removeEntry('boundary.mkv'); }
    },base,at,offset,onlyOpening,picture);
    return blocks(Buffer.from(data,'base64'));
}

function pcmWave(seconds) {
    const rate=24000, data=rate*seconds*2, wave=Buffer.alloc(44+data);
    wave.write('RIFF'); wave.writeUInt32LE(data+36,4); wave.write('WAVEfmt ',8);
    wave.writeUInt32LE(16,16); wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22);
    wave.writeUInt32LE(rate,24); wave.writeUInt32LE(rate*2,28);
    wave.writeUInt16LE(2,32); wave.writeUInt16LE(16,34);
    wave.write('data',36); wave.writeUInt32LE(data,40);
    for (let i=0;i<data/2;i++) wave.writeInt16LE(Math.round(6000*Math.sin(2*Math.PI*330*i/rate)),44+2*i);
    return wave;
}

test('整文件回退后无损截取，保持分轨同步与输出模式',async t=>{
    const video=track('picture',15360,184320), audio=track('sound',48000,577024);
    const delay=1.25;
    // MPEG-1 Layer III, 128 kbps / 44.1 kHz stereo, zero spectral coefficients.
    const silentFrame=Buffer.alloc(417); silentFrame.set([0xff,0xfb,0x90,0x64]);
    const media={'/picture':fixture('youtube-picture.m4s'),'/sound':fixture('youtube-sound.m4s'),
        '/wav':pcmWave(4),'/mp3':Buffer.concat(Array(150).fill(silentFrame)),'/opus':fixture('youtube-sound.webm'),
        '/delayed':retime(audio,delay),'/coarse':retime(video,0,60),
        '/reordered':fixture('hls-av-fragmented.mp4'),'/flac':fixture('preview-flac.m4s')};
    const site=await serve((req,res,u)=>{
        if (u.pathname==='/watch') return html(res,'Clips');
        const data=media[u.pathname];
        if (!data) return;
        // Intentionally ignore all Range requests, like a server without byte-range support.
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':data.length});
        res.end(data); return true;
    });
    t.defer(site.close);
    const b=await launch({offline:true}); t.defer(b.close);
    const h=await host(b);
    await h.eval(`BiliSubtitles.read=async()=>[{title:'English',language:'eng',cues:[{start:6810,end:7330,text:'voice'}]}];true`);
    const page=await b.open(site.origin+'/watch'), tabId=await b.tabId('/watch'), p=await panel(b,tabId);
    const clip={start:6.37,end:8.2};
    const file=(name,kind)=>({url:site.origin+'/'+name,kind,ext:kind==='video' ? 'mp4' : 'm4a'});
    async function save(name,mode,files,range=clip,duration=12) {
        const request={key:name,title:name,tabId,windowId:1,mode,files,clip:range,duration,destination:{path:'clips'},saveAs:false};
        if (mode==='mkv') Object.assign(request,{subtitles:{cid:'123',ids:['1']},clipPlayerClock:true});
        const job=await call(p,request=>mediaCommand('start',{request}),request);
        const done=await until(async()=>{
            const j=(await p.eval('mediaCommand("list")')).find(x=>x.id===job.id);
            return ['done','failed'].includes(j?.state) && j;
        },25000);
        assert.equal(done?.state,'done',JSON.stringify(done || job));
        assert.equal(done.clipStrategy,'full');
        const item=(await call(p,id=>chrome.downloads.search({id}),done.fileId))[0];
        return {bytes:fs.readFileSync(item.filename),name:path.basename(item.filename)};
    }
    const v=file('picture','video'), a=file('sound','audio');
    for (const [mode,inputs,kinds] of [['full',[a,v],['soun','vide']],['video',[v],['vide']],['audio',[a],['soun']]]) {
        const {bytes,name}=await save(mode,mode,inputs);
        assert.equal(name,mode+' [00-06.37_00-08.2].'+(mode==='audio' ? 'm4a' : 'mp4'));
        const streams=tracks(bytes), start=mode==='audio' ? clip.start : 6;
        assert.deepEqual(Object.keys(streams).sort(),kinds);
        for (const [kind,s] of Object.entries(streams)) {
            const time=sampleTime(kind==='vide' ? video : audio,s.first,start);
            assert.ok(Math.abs(time-start)<0.025,'first '+kind+' packet: '+time);
            assert.ok(Math.abs(s.duration-(clip.end-start))<0.06,'duration '+s.duration);
        }
        if (streams.vide) assert.deepEqual((await call(page,decode,bytes.toString('base64'))).slice(0,2),[1920,1080]);
        t.check(mode+' 分轨截取的首个压缩包来自正确时刻，时长、轨道与文件名正确',true);
    }
    const shifted=tracks((await save('offset','full',[v,file('delayed','audio')])).bytes);
    const visual=sampleTime(video,shifted.vide.first,6), sound=sampleTime(audio,shifted.soun.first,6-delay);
    assert.ok(Math.abs(visual-sound-delay)<0.025,'delayed track content: '+JSON.stringify({visual,sound}));
    t.check('两份 fMP4 起始时间不同时保留实际声音延迟',true);
    const mkv=blocks((await save('delayed-sub','mkv',[file('delayed','audio'),v],{start:6.37,end:null})).bytes);
    const first=id=>mkv.find(packet=>packet.id===id);
    const origin=sampleTime(video,first(1).bytes,6)*1000-first(1).time;
    const actual=(sampleTime(audio,first(2).bytes,6-delay)+delay)*1000-first(2).time;
    assert.ok(Math.abs(actual-origin)<2 && Math.abs(first(3).time+origin-6810)<2 && first(3).length===520,
        JSON.stringify({actual,origin,subtitle:first(3).time}));
    t.check('片段截到末尾，音轨在前且有 1.25 秒原始延迟时，字幕、画面和声音保持同一时间基准',true);
    // One tick per frame exposes any adjustment of the A/V clock to suit the text tracks.
    const cases=[[8,1/3,true],[5,0.033],[4.5,0.495],[5,1/24],[5,0.005],[5,1/60],
        [5,0.001001],[5,0.010999],[8,1/3,false,'coarse']];
    for (const [key,offset,onlyOpening,picture] of cases) {
        const packets=await boundaryClip(h,site.origin,key,offset,onlyOpening,picture);
        const origin=(source,id)=>{
            const first=packets.find(p=>p.id===id);
            return 1000*(sampleTime(source,first.bytes,key)+offset)-first.time;
        };
        const start=origin(video,1), sound=origin(audio,2), at=Math.round((key+offset)*1000);
        assert.ok(Math.abs(start-(key+offset)*1000+1)<=1 && Math.abs(start-sound)<=1,JSON.stringify({start,sound,at}));
        const texts=packets.filter(p=>p.id>2);
        const matches=(name,id,from,to)=>{
            const rows=texts.filter(p=>p.id===id && p.bytes.includes(name)), [p]=rows;
            const tolerance=id===3 ? 10 : 1;
            return rows.length===1 && Math.abs(p.time+start-from)<=tolerance && Math.abs(p.time+p.length+start-to)<=tolerance;
        };
        const ok=['forward','reverse','fixed'].every(name=>matches(name,3,start,at+1900)) &&
            matches('opening',4,start,at+350) && (onlyOpening ||
                matches('middle',3,at+717,at+1900) && matches('later',4,at+717,at+1900));
        t.check((picture ? '每帧一个时间刻度，' : '')+'关键帧 '+(key+offset).toFixed(6)+' 秒，片头滚动、逆向、固定弹幕和对白均写入并与音画对齐',ok,
            {start,sound,texts:texts.map(p=>[p.id,p.time,p.length,p.bytes.toString()])});
    }
    const before=site.log.length;
    await call(p,(base,start)=>{
        const track=(kind,url)=>({kind,key:'from-video-'+kind,record:{url:base+'/'+url,name:url+'.m4s',ext:'m4s'}});
        const group={key:'delayed-episode',kind:'video',biliId:'episode',info:{title:'Episode',duration:12},
            tracks:[track('video','picture'),track('audio','delayed')]};
        return startMedia(group,'audio',null,{path:'clips',saveAs:false},undefined,{start,end:null});
    },site.origin,clip.start);
    const audioJob=await until(async()=>{
        const j=(await p.eval('mediaCommand("list")')).find(x=>x.key==='from-video-video');
        return ['done','failed'].includes(j?.state) && j;
    },25000);
    assert.equal(audioJob?.state,'done',JSON.stringify(audioJob));
    const separate=tracks(fs.readFileSync(audioJob.filename)).soun;
    const selected=sampleTime(audio,separate.first,clip.start-delay);
    assert.ok(Math.abs(selected+delay-clip.start)<0.025 && Math.abs(separate.duration-(12-clip.start))<0.05);
    assert.deepEqual(site.log.slice(before).filter(r=>['/delayed','/picture'].includes(r.path)).map(r=>r.path),['/delayed']);
    const standalone=tracks((await save('standalone','audio',[file('delayed','audio')],{start:clip.start,end:null})).bytes).soun;
    assert.ok(Math.abs(sampleTime(audio,standalone.first,clip.start)-clip.start)<0.025);
    t.check('视频卡仅音频沿用影片时间零点并截至片尾，只获取音轨；独立音频按自身起点截取',true);
    const reordered=await save('reordered','full',[file('reordered','video')],{start:0.18,end:0.38},0.5);
    const decoded=await call(page,decode,reordered.bytes.toString('base64'));
    assert.ok(decoded[0]>0 && decoded[2]>=0.3 && decoded[2]<0.5,JSON.stringify(decoded));
    t.check('B 帧在关键帧起点及结尾均能解码',true);
    const flac=await save('lossless','full',[file('flac','audio')],{start:2,end:null},5);
    assert.equal(flac.name,'lossless [00-02_end].mka');
    assert.ok(flac.bytes.includes(Buffer.from('A_FLAC')));
    t.check('独立 FLAC 保留原始编码，单边区间可截取到结尾',true);
    for (const [ext,duration] of [['wav',4],['mp3',150*1152/44100],['opus',3]]) {
        const sound=await save(ext,'audio',[file(ext,'audio')],{start:1,end:null},null);
        assert.equal(sound.name,ext+' [00-01_end].'+ext);
        const length=await call(page,async b64=>{
            const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
            return (await new OfflineAudioContext(1,48000,48000).decodeAudioData(bytes.buffer)).duration;
        },sound.bytes.toString('base64'));
        assert.ok(Math.abs(length-duration+1)<0.12,ext+' decoded duration '+length);
        t.check(ext.toUpperCase()+' 单文件回退可从指定开始时间截到结尾并解码，无需预知总时长',true);
    }
    const dirs=await p.eval('(async()=>{const d=await (await navigator.storage.getDirectory()).getDirectoryHandle("snag-media-v1");return Array.fromAsync(d.keys())})()');
    assert.deepEqual(dirs,[]);
    t.check('整文件回退保留任务提示并在保存后清理暂存',true);
});
