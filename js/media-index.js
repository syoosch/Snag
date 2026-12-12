'use strict';

// An advertised ISO BMFF sidx describes time and byte offsets for this particular
// representation. Without a complete, flat index and a verified 206, keep the full input.
function indexedParts(bytes,track,total) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (view.byteLength < 32 || view.getUint32(0) !== view.byteLength || view.getUint32(4) !== 0x73696478) return;
    const version = view.getUint8(8), scale = view.getUint32(16);
    if (version > 1 || !scale) return;
    const wide = version === 1, table = wide ? 40 : 32;
    if (view.byteLength < table) return;
    const number = i => wide ? Number(view.getBigUint64(i)) : view.getUint32(i);
    // Nonzero presentation origins may require an edit list / Period time offset.
    if (number(20) !== 0) return;
    const count = view.getUint16(table-2);
    if (!count || table+12*count !== view.byteLength) return;
    const {url,initRange,indexRange} = track;
    let offset = indexRange.offset + indexRange.length + number(wide ? 28 : 24);
    const parts = [{url,range:initRange,init:true}];
    for (let i=table;i<view.byteLength;i+=12) {
        const size = view.getUint32(i), duration = view.getUint32(i+4), sap = view.getUint32(i+8);
        if (!size || size >= 0x80000000 || !duration || !Number.isSafeInteger(offset+size) || offset+size > total) return;
        if (track.kind !== 'audio' && ((sap >>> 31) !== 1 || ![1,2].includes((sap>>>28)&7) || (sap & 0x0fffffff))) return;
        parts.push({url,range:{offset,length:size},duration:duration/scale});
        offset += size;
    }
    return parts;
}

async function indexedTrack(track,signal) {
    const {initRange:init,indexRange:index} = track;
    if (!index || !init || track.parts.length !== 1 || track.clipTimelineUnsafe ||
        init.offset !== 0 || !Number.isSafeInteger(init.length) || init.length < 1 ||
        !Number.isSafeInteger(index.offset) || index.offset < init.length ||
        !Number.isSafeInteger(index.length) || index.length < 32 || index.length > 1024*1024) return;
    return withNetworkTimeout(signal,'mediaPlaylistReadFailed',async (s,touch) => {
        const response = await fetchPart(track,{url:track.url,range:index},s);
        const reader = response.body.getReader();
        try {
            const cr = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
            if (response.status !== 206 || !cr || +cr[1] !== index.offset || +cr[2] !== index.offset+index.length-1 ||
                !Number.isSafeInteger(+cr[3]) || +cr[3] <= +cr[2] || !/^(identity)?$/i.test(response.headers.get('content-encoding') || '')) return;
            const bytes = new Uint8Array(index.length);
            let used = 0;
            while (used < bytes.length) {
                const chunk = await reader.read();
                if (chunk.done || used+chunk.value.length > bytes.length) return;
                bytes.set(chunk.value,used); used += chunk.value.length; touch();
            }
            const parts = indexedParts(bytes,track,+cr[3]);
            if (parts) return {...track,parts,indexedTotal:+cr[3],indexedETag:response.headers.get('etag')};
        } finally { await reader.cancel().catch(() => {}); }
    });
}

// A refreshed URL can point at a different representation. Compare the
// resource, version and actual byte ranges before reusing a partial input.
function sameIndexedInput(previous,next,i) {
    if (next.clip.strategy !== previous.clip.strategy || next.clip.offsets[i] !== previous.clip.offsets[i]) return false;
    const a = previous.tracks[i], b = next.tracks[i];
    if (!a.indexedTotal || a.indexedTotal !== b.indexedTotal || a.indexedETag !== b.indexedETag) return false;
    if (a.url !== b.url && (!a.indexedETag || a.indexedETag.startsWith('W/') ||
        MediaSources.contentPath(a.url) !== MediaSources.contentPath(b.url))) return false;
    return a.parts.length === b.parts.length && a.parts.every(({range,duration},j) =>
        duration === b.parts[j].duration && range.offset === b.parts[j].range.offset && range.length === b.parts[j].range.length);
}

async function indexedClipPlan(plan,clip,signal,options) {
    if (!clip || plan.clip?.strategy !== 'full' ||
        !plan.tracks.length || !plan.tracks.every(t=>t.indexRange && t.initRange)) return;
    const tracks = await Promise.all(plan.tracks.map(async track => {
        try { return await indexedTrack(track,signal); }
        catch { signal.throwIfAborted(); }
    }));
    if (!tracks.every(Boolean)) return;
    const selected = MediaSources.clipPlan(tracks,clip,false,options);
    if (selected.strategy !== 'full') Object.assign(plan,{tracks,clip:selected,copy:false});
}
