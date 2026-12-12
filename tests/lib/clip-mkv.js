'use strict';

const assert = require('node:assert/strict');
const {track,sampleTime} = require('./clip-fixtures');

// Inspect just the seekable, non-laced Matroska blocks written by our muxer.
// This keeps the browser tests independent of a system FFprobe installation.
function elements(buffer) {
    const entries = [];
    let offset = 0;
    function number(id) {
        const width = Math.clz32(buffer[offset])-23;
        assert.ok(width >= 1 && width <= (id ? 4 : 8));
        let n = buffer[offset++] & (id ? 255 : 255 >> width);
        for (let i=1; i<width; i++) n=n*256+buffer[offset++];
        return n;
    }
    while (offset < buffer.length) {
        const id = number(true), size = number(false);
        assert.ok(offset+size <= buffer.length);
        entries.push({id,data:buffer.subarray(offset,offset+size)});
        offset+=size;
    }
    return entries;
}
function blocks(bytes) {
    const segment = elements(bytes).find(e=>e.id===0x18538067);
    const packets = [];
    for (const cluster of elements(segment.data).filter(e=>e.id===0x1f43b675)) {
        const entries = elements(cluster.data);
        const base = entries.find(e=>e.id===0xe7).data;
        for (const {id,data} of entries) {
            if (id!==0xa3 && id!==0xa0) continue;
            const group = id===0xa0 && elements(data);
            const payload = group ? group.find(e=>e.id===0xa1).data : data;
            const length = group && group.find(e=>e.id===0x9b)?.data;
            assert.ok((payload[0]&128) && !(payload[3]&6));
            packets.push({id:payload[0]&127,time:base.readUIntBE(0,base.length)+payload.readInt16BE(1),
                length:length && length.readUIntBE(0,length.length),bytes:payload.subarray(4)});
        }
    }
    return packets;
}

function verifyClip(bytes) {
    const packets = blocks(bytes);
    const first = id=>packets.find(p=>p.id===id);
    const origin = (source,id)=>1000*sampleTime(source,first(id).bytes,5)-first(id).time;
    const video = origin(track('picture',15360,184320),1);
    const audio = origin(track('sound',48000,577024),2);
    assert.ok(Math.abs(video-5000)<=3 && Math.abs(audio-video)<=2,JSON.stringify({audio,video}));
    const texts = packets.filter(p=>p.id>2);
    assert.deepEqual([...new Set(texts.map(p=>p.id))].sort(),[3,4,5]);
    const timing = (value,start,end,tolerance=2)=>{
        const p=texts.find(p=>p.bytes.includes(value));
        assert.ok(p && Math.abs(p.time+video-start)<=tolerance && Math.abs(p.time+p.length+video-end)<=tolerance,
            JSON.stringify({value,start,end,video,times:texts.map(p=>[p.time,p.length,p.bytes.toString()])}));
    };
    timing('跨起点',5000,5500);
    timing('跨终点',6620,7150);
    timing('English line',5740,6390);
    timing('滚动弹幕',5000,7150,12);
    assert.ok(!bytes.includes('区间外'));
    assert.match(first(3).bytes.toString(),/\\move\(720,/);
}
module.exports = {verifyClip,blocks};
