'use strict';

function imageFiles(group) {
    const tracks = group.tracks, best = tracks[0];
    return SidebarImages.urls(group).map(url=>{
        const captured = tracks.find(t=>t.record.url===url);
        const record = (captured || best).record;
        const frame = frames.get(record.frameId ?? group.point?.frameId);
        const page = frame && (!record.documentId || record.documentId===frame.documentId) && frame.url;
        const policy = group.point?.policy || frame?.referrerPolicy;
        const same = new URL(url).origin===new URL(record.url).origin;
        const observedRef = record.requestHeaders?.referer;
        const allowed = MediaSources.originReferrer(observedRef || (record.fromPage && page),url,policy);
        const headers = captured ? {...record.requestHeaders} : {};
        delete headers.referer;
        if (allowed) headers.referer = same && observedRef || allowed;
        return {url,kind:'image',headers,size:captured?.image.size || 0,upgrade:!captured,
            serverName:captured?.record.imageResponseName};
    });
}
async function eligibleImageFiles(group) {
    const files=imageFiles(group), captured=new Set(group.tracks.map(t=>t.record.url));
    const candidates=files.filter(f=>!captured.has(f.url));
    if (!candidates.length) return files;
    const accepted=await chrome.runtime.sendMessage({Message:'sidebarPageFiles',tabId,files:candidates.map(({url,kind})=>({url,kind}))});
    const allowed=new Set((accepted || []).map(f=>f.url));
    return files.filter(f=>captured.has(f.url) || allowed.has(f.url));
}

// Structured-clone the Blob locally; the row owns and revokes its display URL.
function previewBytes(file,signal) {
    const token=crypto.randomUUID(), channel=new BroadcastChannel('snag-image-'+token);
    return new Promise((resolve,reject)=>{
        const cancel=()=>{ channel.postMessage('cancel'); end(); reject(new Error('cancelled')); };
        const timer=setTimeout(cancel,30000);
        function end() { clearTimeout(timer); signal.removeEventListener('abort',cancel); channel.close(); }
        if (signal.aborted) { cancel(); return; }
        signal.addEventListener('abort',cancel,{once:true});
        channel.onmessage=event=>{
            if (event.data==='ready') { channel.postMessage('read'); return; }
            end(); resolve(event.data);
        };
        mediaCommand('imagePreview',{request:{token,file}}).catch(error=>{ end(); reject(error); });
    });
}
function imagePreview(img,group,original=false,report) {
    const life=new AbortController(), best=group.tracks[0], record=best.record;
    let objectUrl;
    async function display(url,source,meta) {
        img.src=url;
        await img.decode();
        if (life.signal.aborted) return;
        const values={...meta,width:img.naturalWidth,height:img.naturalHeight};
        SidebarImages.measure(record.inline ? group.point.key : source,values);
        report?.(values,source);
    }
    async function load() {
        if (record.inline) { await display(record.url,record.url); return; }
        const sources=original ? await eligibleImageFiles(group) : imageFiles(group);
        const known=sources.find(f=>f.url===record.url);
        if (!original && !SnagImageSources.needsReferrer(new URL(record.url)) && !best.image?.protectedPreview) {
            try { await display(record.url,record.url); return; }
            catch { if (life.signal.aborted || !Object.keys(known?.headers || {}).length) { if (!life.signal.aborted) report?.(null); return; } }
        }
        for (const file of original ? sources : [known]) {
            if (life.signal.aborted || !file) return;
            try {
                const {blob,responseUrl,serverName}=await previewBytes(file,life.signal);
                const type=SnagFormat.imageMime(new Uint8Array(await blob.slice(0,512).arrayBuffer())) || blob.type;
                if (life.signal.aborted) return;
                if (objectUrl) URL.revokeObjectURL(objectUrl);
                objectUrl=URL.createObjectURL(type===blob.type ? blob : blob.slice(0,blob.size,type));
                await display(objectUrl,file.url,{type,size:blob.size,protectedPreview:!original,responseUrl,serverName});
                return;
            } catch { /* Try the best observed file if the candidate cannot be displayed. */ }
        }
        if (!life.signal.aborted) report?.(null);
    }
    load().catch(()=>{ if (!life.signal.aborted) report?.(null); });
    return ()=>{ life.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
}

// A size filter can hide a card before its thumbnail ever intersects the viewport.
const imageDimensions = (() => {
    const active=new Map(), failed=new Set();
    let waiting=new Map();
    function next() {
        for (const [key,group] of waiting) {
            if (active.size>=3) break;
            waiting.delete(key);
            const img=new Image();
            img.referrerPolicy='no-referrer'; img.decoding='async';
            const stop=imagePreview(img,group,false,values=>{
                if (!active.has(key)) return;
                if (!values) failed.add(key);
                active.get(key)(); active.delete(key);
                next();
            });
            active.set(key,()=>{ stop(); img.removeAttribute('src'); });
        }
    }
    return groups=>{
        const needed=new Map();
        for (const group of groups) {
            const track=group.tracks[0];
            if (track.image.width && track.image.height) continue;
            needed.set(track.record.inline ? group.key : track.record.url,group);
        }
        for (const [key,stop] of active) if (!needed.has(key)) { stop(); active.delete(key); }
        for (const key of failed) if (!needed.has(key)) failed.delete(key);
        for (const key of active.keys()) needed.delete(key);
        for (const key of failed) needed.delete(key);
        waiting=needed;
        next();
    };
})();
