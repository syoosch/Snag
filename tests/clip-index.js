'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {launch,serve,send,html,test,until} = require('./lib/harness');
const {call,panel} = require('./lib/bili-batch');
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
        const incoming=rejectMediaRanges && !isIndex ? {headers:{}} : req;
        send(incoming,res,file.bytes,name==='v' ? 'video/mp4' : 'audio/mp4',{'ETag':'"clip-index-'+name+'"'});
        return true;
    });
    t.defer(site.close);
    const browser=await launch({offline:true});t.defer(browser.close);
    const page=await browser.open(site.origin+'/watch'),tabId=await browser.tabId('/watch'),p=await panel(browser,tabId);
    for (const source of ['dash','indexed','ignored']) {
        rejectMediaRanges=source==='ignored';
        const seen=site.log.length;
        const direct=['v','a'].map(name=>({url:site.origin+'/'+name+'.mp4',kind:name==='v'?'video':'audio',ext:'mp4',
            initRange:files[name].initRange,indexRange:files[name].indexRange}));
        const request={tabId,windowId:1,key:source,title:source,mode:'full',duration:12,clip:{start:5.34,end:7.15},
            files:source==='dash' ? [{kind:'video',playlist:'dash',url:site.origin+'/index.mpd'}] : direct,
            saveAs:false,destination:{path:'clips'}};
        const job=await call(p,request=>mediaCommand('start',{request}),request);
        const finished=await until(async()=>{
            const state=(await p.eval('mediaCommand("list")')).find(row=>row.id===job.id);
            return ['done','failed'].includes(state?.state) && state;
        },35000);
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
        const [width,height,duration]=await call(page,decode,fs.readFileSync(item.filename).toString('base64'));
        assert.deepEqual([width,height],[1920,1080]); assert.ok(duration>=1.8 && duration<=2.24,String(duration));
        t.check(source==='dash' ? '从 DASH SegmentBase 找到 SIDX，按真实音视频分片字节范围下载并解码' :
            rejectMediaRanges ? '索引返回 206、后续 Range 返回 200 时，任务回退整文件并正确保存和解码片段' :
            '独立分轨文件使用明示初始化和索引区间，跳过两轨其余字节',true);
    }
});
