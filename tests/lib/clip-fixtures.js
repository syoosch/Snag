'use strict';

const {fixture} = require('./harness');
const {boxes} = require('./mp4');

// Same twelve-second movie as the capture tests. Its video advances by 0.5 s
// per fragment, but the AAC encoder advances by 0.512 s per fragment.
function track(name,scale,length) {
    const parts = [];
    for (const box of boxes(fixture('youtube-'+name+'.m4s'))) {
        if (box.name === 'mfra') break;
        if (!parts.length || box.name === 'moof') parts.push([]);
        parts.at(-1).push(box.data);
    }
    const init = Buffer.concat(parts.shift());
    const segments = parts.map(group=>{
        const traf = boxes(group[0].subarray(8)).find(b=>b.name==='traf');
        const tfdt = boxes(traf.data.subarray(8)).find(b=>b.name==='tfdt').data;
        const start = tfdt[8] === 1 ? Number(tfdt.readBigUInt64BE(12)) : tfdt.readUInt32BE(12);
        return {start,bytes:Buffer.concat(group)};
    });
    segments.forEach((s,i)=>{s.duration = (segments[i+1]?.start ?? length)-s.start;});
    return {scale,init,segments};
}

async function decode(base64) {
    const blob = new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:'video/mp4'});
    const video = document.createElement('video');
    const url = URL.createObjectURL(blob);
    try {
        video.muted = true;
        video.preload = 'auto';
        await new Promise((resolve,reject)=>{
            video.onloadeddata = resolve;
            video.onerror = ()=>reject(new Error('decoder error '+video.error?.message));
            video.src = url;
        });
        const context = document.createElement('canvas').getContext('2d');
        for (const position of [0.08,video.duration-0.1]) {
            await new Promise(resolve=>{video.onseeked=resolve;video.currentTime=position;});
            context.drawImage(video,0,0);
        }
        return [video.videoWidth,video.videoHeight,video.duration];
    } finally {
        video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url);
    }
}

const child = (box,name)=>boxes(box.data.subarray(8)).find(b=>b.name===name);
function tracks(bytes) {
    const moov=boxes(bytes).find(b=>b.name==='moov');
    return Object.fromEntries(boxes(moov.data.subarray(8)).filter(b=>b.name==='trak').map(t=>{
        const mdia=child(t,'mdia'), mdhd=child(mdia,'mdhd').data;
        const table=child(child(mdia,'minf'),'stbl'), sizes=child(table,'stsz').data;
        const address=child(table,'stco').data.readUInt32BE(16);
        const size=sizes.readUInt32BE(12) || sizes.readUInt32BE(20);
        return [child(mdia,'hdlr').data.toString('ascii',16,20),{
            duration:mdhd.readUInt32BE(24)/mdhd.readUInt32BE(20),first:bytes.subarray(address,address+size)
        }];
    }));
}

// Use the first compressed packet to identify which source instant was actually
// selected. Equal track lengths alone would miss a whole-second sync error.
function sampleTime(source,packet,near) {
    for (const seg of source.segments.filter(s=>Math.abs(s.start/source.scale-near)<1)) {
        const top=boxes(seg.bytes), traf=child(top[0],'traf');
        const run=child(traf,'trun').data, delta=child(traf,'tfhd').data.readUInt32BE(16);
        const payload=top.find(b=>b.name==='mdat').data;
        let at=8;
        const sizes=16+4*(!!(run[11]&1)+!!(run[11]&4));
        for (let i=0;i<run.readUInt32BE(12);i++) {
            const size=run.readUInt32BE(sizes+i*4);
            if (payload.subarray(at,at+size).equals(packet)) return (seg.start+i*delta)/source.scale;
            at+=size;
        }
    }
    throw new Error('First output packet does not match an original encoded packet around '+near);
}
module.exports = {track,decode,child,tracks,sampleTime};
