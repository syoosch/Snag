'use strict';

const retention = 10 * 60 * 1000;
const jobs = new Map(), garbage = new Map(), saves = new Map();
const MAX_ACTIVE_JOBS = 2;
const waitingJobs = new Set();
const acceptedImageBatches = new Set();
const retryable = new Set(['mediaSourceFailed','mediaSaveFailed','mediaFolderAccess','mediaBadFile','mediaSegmentIncomplete','mediaSegmentUnavailable','mediaSegmentQuality','mediaAttachmentUnexpected',
    'mediaDanmakuFailed','mediaDanmakuLimited','mediaDanmakuUnavailable','mediaDanmakuMux',
    'mediaSubtitleFailed','mediaSubtitleLimited','mediaSubtitleUnavailable','mediaSubtitleLogin']);
const jobName = /^job-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
let root, recentTimer;
const hostInstance = crypto.randomUUID();
let snapshotNumber = 0;
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
function sourceError(reason,status,retryAfter) {
    return Object.assign(new Error('mediaSourceFailed'),{sourceFailure:{reason,status},retryAfter});
}
function transportError(error) {
    if (error.name === 'TypeError' || error.name === 'NetworkError') throw Object.assign(sourceError(),{networkFailure:true});
    throw error;
}
async function withNetworkTimeout(signal,stage,fn) {
    signal.throwIfAborted();
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    let timer;
    const activity = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(sourceError('mediaRequestTimeout')),45000);
    };
    signal.addEventListener('abort',cancel,{once:true});
    activity();
    try { return await fn(controller.signal,activity); }
    catch (error) {
        signal.throwIfAborted();
        const failure = controller.signal.aborted ? controller.signal.reason : error;
        if (failure.message === 'mediaSourceFailed' || ['TypeError','NetworkError'].includes(failure.name)) {
            const detail = sourceError(failure.sourceFailure?.reason,failure.sourceFailure?.status,failure.retryAfter);
            detail.sourceFailure.stage = stage;
            detail.networkFailure = failure.networkFailure;
            throw detail;
        }
        throw failure;
    }
    finally { clearTimeout(timer); signal.removeEventListener('abort',cancel); }
}
async function bridge(op,params = {}) {
    const reply = await chrome.runtime.sendMessage({mediaTarget:'bridge',op,...params});
    if (!reply?.ok) throw new Error(reply?.error || 'mediaUnavailable');
    return reply.value;
}
async function remove(dir,name,recursive = false) {
    for (let i = 0; ; i++) {
        try { await dir.removeEntry(name,{recursive}); return; }
        catch (error) {
            if (error.name === 'NotFoundError') return;
            if (i >= 4) throw error;
            await wait(30 * (i + 1));
        }
    }
}
async function discard(job,requireRemoval = false) {
    for (const file of job.request?.files || []) {
        if (file.recording) bridge('recordingRelease',{source:file.recording}).catch(() => {});
    }
    if (job.directory) {
        try { await remove(root,job.id,true); }
        catch (error) {
            if (requireRemoval) throw error;
            garbage.get(root).add(job.id);
        }
        job.directory = null;
    }
    job.ready = []; job.counts = []; job.partCounts = []; job.totalParts = 0;
}
async function forgetImageRetry(job) {
    if (!job.retryStored) return;
    await ImageBatchRetries.remove(job.id).catch(console.warn);
    job.retryStored = false;
}
function view(job) {
    const {id,key,tabId,windowId,title,mode,state,error,sourceFailure,expires,fileId,total} = job;
    return {id,key,tabId,windowId,title,mode,state,error,sourceFailure,expires,fileId,total,result:job.result,segmentProgress:job.segmentProgress,
        sourceUrl:job.sourceUrl,sourceIncognito:job.sourceIncognito,replacesFileId:job.replacesFileId,filename:job.filename,destination:job.savedDestination,
        totalParts:job.totalParts,completedParts:job.partCounts?.reduce((sum,n) => sum+n,0),canRetry:state === 'failed' && !!job.request,
        imageBatch:job.imageBatch,batchTitle:job.batchTitle,retryStored:job.retryStored,attachment:job.attachment,
        clip:job.clip,clipStrategy:job.clipStrategy,danmakuProgress:job.danmakuProgress,trackOptions:job.trackOptions,
        bytes:job.counts.reduce((a,b) => a+b,0)};
}
function jobViews() {
    return [...jobs.values()].map(view).concat(BiliBatches.views());
}
function historySnapshot() {
    return {instance:hostInstance,revision:++snapshotNumber,jobs:jobViews()};
}
function publishJobs() {
    clearTimeout(recentTimer);
    recentTimer = null;
    const snapshot = historySnapshot();
    chrome.runtime.sendMessage({mediaTarget:'sidebar',...snapshot}).catch(() => {});
    return snapshot;
}
function notify(immediate = false) {
    if (immediate) publishJobs();
    else if (!recentTimer) recentTimer = setTimeout(publishJobs,200);
}
async function reap() {
    const now = Date.now();
    for (const [id,job] of jobs) {
        if (job.expires && job.expires <= now && !job.task && !job.releasing) {
            jobs.delete(id); await discard(job); notify(true);
        }
    }
    for (const [dir,names] of garbage) {
        for (const name of names) {
            try { await remove(dir,name,true); names.delete(name); } catch { /* retry on the next pass */ }
        }
    }
}
const initialized = (async () => {
    await bridge('admit');
    const storage = await navigator.storage.getDirectory();
    root = await storage.getDirectoryHandle('snag-media-v1',{create:true});
    const previous = await storage.getDirectoryHandle('framepick-media-v1').catch(error => {
        if (error.name !== 'NotFoundError' && error.name !== 'TypeMismatchError') throw error;
    });
    for (const dir of [root,previous].filter(Boolean)) {
        const names = new Set();
        garbage.set(dir,names);
        for await (const name of dir.keys()) if (jobName.test(name)) names.add(name);
    }
    await reap();
    await SnagFolders.recoverGranted().catch(console.warn);
    await bridge('clearRules');
    setInterval(() => reap().catch(console.warn),15000);
})();
initialized.catch(console.warn);

async function fetchPart(file,part,signal) {
    const url = MediaSources.address(part.url);
    const sameOrigin = new URL(url).origin === new URL(file.originalUrl || file.url).origin;
    const headers = new Headers();
    const special = {};
    for (const [name,val] of Object.entries(file.headers || {})) {
        const key = name.toLowerCase();
        if (key === 'referer') {
            const referer = file.pageReferrerPolicy ? MediaSources.originReferrer(val,url,file.pageReferrerPolicy) : val;
            if (referer) special[key] = referer;
        } else if (sameOrigin && ['origin','user-agent'].includes(key)) special[key] = val;
        if (sameOrigin && key === 'authorization') headers.set(name,val);
    }
    const r = part.range;
    if (r) headers.set('Range','bytes=' + r.offset + '-' + (r.offset+r.length-1));
    // Header rules only live until response headers arrive. Two requests for the
    // same signed URL may have different referrers and must never share a rule.
    return navigator.locks.request('snag-source-' + url,{signal},async () => {
        let rule;
        try {
            if (Object.keys(special).length) rule = await bridge('headers',{url,headers:special});
            signal.throwIfAborted();
            const response = await fetch(url,{headers,credentials:'include',cache:'no-store',signal,
                ...(file.subtitle && {redirect:'error',credentials:'omit'})}).catch(transportError);
            if (!response.ok) {
                await response.body?.cancel().catch(() => {});
                throw sourceError(undefined,response.status,response.headers.get('Retry-After'));
            }
            if (!response.body) throw sourceError('mediaResponseIncomplete');
            return response;
        } finally { if (rule) await bridge('release',{id:rule}); }
    });
}
function imageResponse(file,response) {
    const responseUrl = response.url || file.url;
    const serverName = SnagImageSources.dispositionName(response.headers.get('content-disposition')) ||
        (responseUrl === file.url ? file.serverName : '');
    return {responseUrl,serverName};
}
async function sendImagePreview({token,file}) {
    if (!/^[a-f\d-]{36}$/.test(token) || file?.kind!=='image') throw new Error('mediaBadFile');
    const channel = new BroadcastChannel('snag-image-'+token), controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),25000), signal=controller.signal;
    try {
        await new Promise((resolve,reject)=>{
            signal.addEventListener('abort',()=>reject(new Error('mediaUnavailable')),{once:true});
            channel.onmessage=e=>{
                if (e.data==='cancel') controller.abort();
                if (e.data==='read') resolve();
            };
            channel.postMessage('ready');
        });
        const response=await fetchPart(file,{url:file.url},signal);
        const type=(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
        if (/^(?:text\/html|application\/json)/.test(type)) throw new Error('mediaBadFile');
        channel.postMessage({blob:await response.blob(),...imageResponse(file,response)});
    } finally { clearTimeout(timer); controller.abort(); channel.close(); }
}
async function readList(file,signal,activity) {
    const response = await fetchPart(file,{url:file.url},signal);
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let bytes = 0, text = '';
    try {
        for (;;) {
            const {value,done} = await reader.read();
            if (done) break;
            activity();
            bytes += value.length;
            if (bytes > 16 * 1024 * 1024) throw new Error('mediaBadFile');
            text += decoder.decode(value,{stream:true});
        }
        text += decoder.decode();
        if (/^\s*(?:<!doctype\s+html\b|<html\b|[\[{])/i.test(text)) throw sourceError('mediaUnexpectedResponse');
        return {text,url:response.url};
    } finally { await reader.cancel().catch(() => {}); }
}
async function checkSpace(job) {
    const {quota,usage} = await navigator.storage.estimate();
    if (!quota) return;
    const remaining = job.sizes.reduce((n,size,i) => n + (job.plan.tracks[i].local ? 0 : Math.max(0,size-(job.counts[i] || 0))),0);
    // Audio extraction can read a sparse local file with a tiny audio payload. Its logical size is not an output estimate.
    const fullPlaylist = job.mode === 'full' && job.plan.tracks[0].playlist;
    const output = !job.plan.copy && (job.plan.tracks.length > 1 || fullPlaylist || job.mode === 'mkv') ? job.total : 0;
    if (remaining + output > quota - usage) throw new Error('mediaSpace');
}
async function appendPart(job,index,track,part,out,signal,activity) {
    // Some CDNs cap the first GET. Continue from Content-Range instead of saving
    // a valid-looking prefix of the movie.
    let range = part.range, remainder = false;
    do {
        const clipRange = range && job.plan.clip && job.plan.clip.strategy !== 'full';
        const response = await fetchPart(track,{...part,range},signal).catch(error => {
            if (clipRange && error.sourceFailure?.status === 416) throw new Error('mediaClipRangeUnavailable');
            throw error;
        });
        const reader = response.body.getReader();
        try {
            if (job.clip && !response.headers.has('content-length') && (response.headers.has('icy-name') || response.headers.has('icy-metaint')))
                throw new Error('mediaLive');
            if (track.attachment) attachmentResponse(track,response,remainder);
            if (track.imageVersion) {
                const mime=(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
                if (mime && !mime.startsWith('image/') && mime!=='application/octet-stream') throw sourceError('mediaUnexpectedResponse');
                if (!remainder) Object.assign(track,imageResponse(track,response));
                track.mime=mime;
                track.ext=SnagFormat.extension({type:mime,url:response.url}) || track.ext;
            }
            if (job.plan.copy && !track.ext) track.ext = SnagFormat.extension({type:response.headers.get('content-type'),url:response.url});
            if (['video','audio'].includes(track.kind) && /^(text\/html|application\/json)\b/i.test(response.headers.get('content-type') || '')) throw sourceError('mediaUnexpectedResponse');
            const cr = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get('content-range') || '');
            if (clipRange && (response.status !== 206 || !cr || +cr[1] !== range.offset ||
                +cr[2] !== range.offset+range.length-1 || track.indexedTotal && +cr[3] !== track.indexedTotal ||
                track.indexedETag && response.headers.get('etag') !== track.indexedETag ||
                !/^(identity)?$/i.test(response.headers.get('content-encoding') || ''))) throw new Error('mediaClipRangeUnavailable');
            if (response.status === 206 && (!cr || Number(cr[1]) !== (range?.offset || 0))) throw sourceError('mediaResponseIncomplete');
            const size = cr && cr[3] !== '*' ? +cr[3] : Number(response.headers.get('content-length')) || 0;
            if (!part.key && !part.range && track.parts.length === 1 && size && size !== job.sizes[index]) {
                job.sizes[index] = size;
                job.total = job.sizes.every(n => n > 0) ? job.sizes.reduce((a,b) => a+b,0) : 0;
                await checkSpace(job);
            }
            let skip = response.status === 200 && range ? range.offset : 0;
            let left = range?.length ?? Infinity;
            let written = 0;
            for (;;) {
                const {value,done} = await reader.read().catch(transportError);
                if (done) break;
                activity();
                if (skip >= value.length) { skip -= value.length; continue; }
                const block = value.subarray(skip, Math.min(value.length, skip + left));
                skip = 0;
                await out.write(block);
                written += block.length; left -= block.length;
                if (!job.totalParts && !part.key) { job.counts[index] += block.length; notify(); }
                if (left === 0) break;
            }
            if (!written && part.key && !range && response.status === 200) throw new Error('mediaBadFile');
            const emptyFile = !range && response.status === 200 &&
                (track.attachment === false || track.attachment && ['txt','csv','tsv'].includes(track.responseExt));
            if ((!written && !emptyFile) || (cr && written !== Math.min(range?.length ?? Infinity,Number(cr[2])-Number(cr[1])+1))) throw sourceError('mediaResponseIncomplete');
            const next = (range?.offset || 0) + written;
            const end = part.range ? part.range.offset + part.range.length : cr && cr[3] !== '*' ? +cr[3] : next;
            remainder = next < end;
            if (remainder && response.status !== 206) throw sourceError('mediaResponseIncomplete');
            if (remainder) range = {offset:next,length:end-next};
        } finally { await reader.cancel().catch(() => {}); }
    } while (remainder);
}

async function readKeyBytes(track,url,signal,activity) {
    if (/^data:/i.test(url)) return MediaSources.inlineKey(url);
    const response = await fetchPart(track,{url},signal);
    const reader = response.body.getReader(), bytes = new Uint8Array(64);
    try {
        const mime = (response.headers.get('content-type') || '').split(';')[0].trim();
        if (/^(?:text\/html|application\/xhtml\+xml|(?:text|application)\/(?:[\w.+-]+\+)?json)$/i.test(mime)) throw sourceError('mediaUnexpectedResponse');
        if (response.status === 206 && response.headers.get('content-range') !== 'bytes 0-15/16') throw new Error('mediaBadFile');
        let size = 0;
        for (;;) {
            const {value,done} = await reader.read().catch(transportError);
            if (done) break;
            activity();
            bytes.set(value.subarray(0,bytes.length-size),size);
            size += value.length;
            if (size > 16) break;
        }
        const prefix = new TextDecoder().decode(bytes.subarray(0,size)).trimStart();
        if (/^(?:<!doctype\s+html\b|<html\b|<body\b)/i.test(prefix)) throw sourceError('mediaUnexpectedResponse');
        if (prefix.startsWith('{') || prefix.startsWith('[')) {
            let json;
            try { json = JSON.parse(prefix); } catch { /* A binary key can also start with an ASCII bracket. */ }
            if (json !== undefined || size > 16 && /^(?:\{\s*"|\[\s*["{\d])/.test(prefix)) throw sourceError('mediaUnexpectedResponse');
        }
        if (size !== 16) throw new Error('mediaBadFile');
        return bytes.subarray(0,16);
    } finally { await reader.cancel().catch(() => {}); }
}
// Share one retry budget and import for the key. Each media transfer keeps its own retry budget.
function decryptionKey(keys,track,url,signal) {
    if (!keys.has(url)) {
        const imported = retryPart(signal,() => withNetworkTimeout(signal,'mediaSegmentReadFailed',async (s,touch) => {
            const bytes = await readKeyBytes(track,url,s,touch);
            try { return await crypto.subtle.importKey('raw',bytes,'AES-CBC',false,['decrypt']); }
            finally { bytes.fill(0); }
        })).catch(error => {
            keys.delete(url);
            if (!signal.aborted) error.keyReadFailed = true;
            throw error;
        });
        keys.set(url,imported);
    }
    return keys.get(url);
}
async function writeTrackPart(job,index,track,part,out,signal,keys) {
    const read = target => withNetworkTimeout(signal,track.playlist ? 'mediaSegmentReadFailed' : 'mediaFileReadFailed',
        (s,touch) => appendPart(job,index,track,part,target,s,touch));
    if (!part.key) return read(out);
    const key = await decryptionKey(keys,track,part.key.url,signal);
    // Web Crypto verifies CBC padding for the complete segment, including when the HTTP source uses ranges.
    const chunks = [];
    await read({write:chunk => { chunks.push(chunk); }});
    const size = chunks.reduce((sum,chunk) => sum+chunk.length,0);
    if (!size || size % 16) throw new Error('mediaBadFile');
    const cipher = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { cipher.set(chunk,offset); offset += chunk.length; }
    chunks.length = 0;
    const iv = Uint8Array.from(part.key.iv.match(/../g),byte => Number.parseInt(byte,16));
    signal.throwIfAborted();
    let clear;
    try { clear = await crypto.subtle.decrypt({name:'AES-CBC',iv},key,cipher); }
    catch (error) { if (error.name === 'OperationError') throw new Error('mediaBadFile'); throw error; }
    signal.throwIfAborted();
    await out.write(clear);
    if (!job.totalParts) { job.counts[index] += clear.byteLength; notify(); }
}

// Fail a window as a unit. Join cancelled writers before their scratch directory is removed.
async function runWindow(items,signal,run) {
    signal.throwIfAborted();
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    const fail = error => controller.abort(error);
    try {
        const results = await Promise.allSettled(items.map(async (item,index) => {
            try { return await run(item,index,controller.signal,fail); }
            catch (error) { fail(error); throw error; }
        }));
        controller.signal.throwIfAborted();
        return results.map(result => result.value);
    } finally { signal.removeEventListener('abort',cancel); }
}
function partRetryDelay(error,attempt) {
    if (attempt >= 2 || error.keyReadFailed) return;
    const {status,reason} = error.sourceFailure || {};
    if (!error.networkFailure && reason !== 'mediaRequestTimeout' && ![408,429,500,502,503,504].includes(status)) return;
    let delay = 200 * 2 ** attempt;
    if (error.retryAfter) {
        const value = error.retryAfter.trim();
        const suggested = /^\d+$/.test(value) ? Number(value)*1000 : Date.parse(value)-Date.now();
        if (!Number.isNaN(suggested)) delay = Math.max(delay,suggested);
    }
    // Leave a longer server-requested wait to an explicit later retry.
    if (delay <= 2000) return delay;
}
function waitForRetry(ms,signal) {
    signal.throwIfAborted();
    return new Promise((resolve,reject) => {
        const cancel = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener('abort',cancel); resolve(); },ms);
        signal.addEventListener('abort',cancel,{once:true});
    });
}
async function retryPart(signal,run) {
    for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try { return await run(); }
        catch (error) {
            signal.throwIfAborted();
            const delay = partRetryDelay(error,attempt);
            if (delay == null) throw error;
            await waitForRetry(delay,signal);
        }
    }
}
function stagePart(job,index,part,handle,signal,write) {
    return retryPart(signal,async () => {
        const writer = await handle.createWritable();
        let received = 0;
        try {
            await write(part,{write:async block => {
                await writer.write(block);
                received += block.byteLength;
                job.counts[index] += block.byteLength;
                notify();
            }},signal);
            signal.throwIfAborted();
            await writer.close();
            return await handle.getFile();
        } catch (error) {
            job.counts[index] -= received;
            notify();
            await writer.abort().catch(() => {});
            throw error;
        }
    });
}
async function receiveParts(job,index,track,out,signal,abortParts,write) {
    const name = 'parts-' + index;
    const scratch = await job.directory.getDirectoryHandle(name,{create:true});
    const width = Math.max(1,Math.floor(4/job.plan.tracks.length));
    const staged = new Map();
    let next = 0, nextCommit = 0, active = 0;
    function fill() {
        // A slow first part can occupy one slot while later parts finish. Bound both active requests and disk backlog.
        while (!signal.aborted && active < width && next < track.parts.length && next - nextCommit < width + 2) {
            const slot = next++;
            active++;
            const transfer = scratch.getFileHandle(String(slot),{create:true})
                .then(handle => stagePart(job,index,track.parts[slot],handle,signal,write))
                .catch(abortParts)
                .finally(() => { active--; fill(); });
            staged.set(slot,transfer);
        }
    }
    try {
        fill();
        while (nextCommit < track.parts.length) {
            const file = await staged.get(nextCommit);
            signal.throwIfAborted();
            for await (const chunk of file.stream()) {
                signal.throwIfAborted();
                await out.write(chunk);
            }
            await remove(scratch,String(nextCommit));
            staged.delete(nextCommit++);
            job.partCounts[index]++;
            notify();
            fill();
        }
    } catch (error) {
        abortParts(error);
        throw error;
    } finally {
        await Promise.allSettled(staged.values());
        await remove(job.directory,name,true);
    }
}
async function receive(job,index,track,signal,abortParts,keys = new Map()) {
    if (job.ready[index]) return;
    if (track.local) {
        job.ready[index] = track.local;
        job.counts[index] = track.local.size;
        notify(); return;
    }
    const name = 'input-' + index;
    const file = await job.directory.getFileHandle(name,{create:true});
    const out = await file.createWritable();
    const write = (part,target,s) => writeTrackPart(job,index,track,part,target,s,keys);
    job.counts[index] = 0;
    try {
        if (track.recording) {
            const source = track.recording;
            while (job.counts[index] < source.size) {
                signal.throwIfAborted();
                const chunk = await bridge('recordingRead',{source,offset:job.counts[index]});
                if (!chunk) throw new Error('mediaSourceFailed');
                const block = Uint8Array.from(atob(chunk),c => c.charCodeAt(0));
                await out.write(block); job.counts[index] += block.length; notify();
            }
        } else if (job.totalParts) await receiveParts(job,index,track,out,signal,abortParts,write);
        else for (const part of track.parts) await write(part,out,signal);
        signal.throwIfAborted();
        await out.close();
        if (track.attachment) await checkAttachment(await file.getFile(),track);
        job.ready[index] = file;
        if (track.recording) bridge('recordingRelease',{source:track.recording}).catch(() => {});
    } catch (error) {
        await out.abort().catch(() => {});
        await remove(job.directory,name);
        job.counts[index] = 0;
        if (job.partCounts) job.partCounts[index] = 0;
        throw error;
    }
}
function attachmentResponse(track,response,remainder) {
    const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (mime === 'text/html' || mime === 'application/xhtml+xml' ||
        SnagFormat.attachmentMime(track.ext) && /^application\/(?:[^;]+\+)?json$/.test(mime)) throw new Error('mediaAttachmentUnexpected');
    if (remainder) return;
    const disposition = response.headers.get('content-disposition') || '';
    const encoded = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(disposition);
    const plain = /(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(disposition);
    let name = plain?.[1] || plain?.[2];
    if (encoded) {
        try { name = decodeURIComponent(encoded[1].trim()); } catch { /* Keep the ordinary filename when available. */ }
    }
    track.responseName = name?.trim().split(/[\\/]/).pop();
    const expected = SnagFormat.attachmentExtension({name:track.responseName}) || track.ext;
    const served = SnagFormat.attachmentExtension({type:mime});
    const genericZip = served === 'zip' && /^(docx|xlsx|pptx|docm|xlsm|pptm|xlsb|od[tsgp]|epub)$/.test(expected);
    track.responseExt = !served || genericZip || served === 'txt' && expected !== 'bin' ? expected : served;
}
async function checkAttachment(file,track) {
    const prefix = new Uint8Array(await file.slice(0,2048).arrayBuffer());
    const encoding = prefix[0]===0xff && prefix[1]===0xfe ? 'utf-16le' : prefix[0]===0xfe && prefix[1]===0xff ? 'utf-16be' : 'utf-8';
    const text = new TextDecoder(encoding).decode(prefix).trimStart().replace(/^(?:(?:<!--[\s\S]*?-->|<\?xml[^>]*\?>)\s*)+/i,'');
    if (/^<(?:!doctype\s+html\b|(?:html|head|body|form|script|meta|title|iframe|div)(?:\s|>))/i.test(text)) throw new Error('mediaAttachmentUnexpected');
    // Office Open XML may also use an OLE container when password protected.
    const pdf = /^%PDF-\d\.\d/.test(text) || track.responseExt==='pdf' && /%PDF-\d\.\d/.test(text.slice(0,1024));
    if (track.responseExt === 'pdf' && !pdf) throw new Error('mediaAttachmentUnexpected');
    if (/^(docx|xlsx|pptx|docm|xlsm|pptm|xlsb|od[tsgp]|epub)$/.test(track.responseExt)) {
        const zip = prefix[0]===0x50 && prefix[1]===0x4b && [3,5,7].includes(prefix[2]) && prefix[3]===prefix[2]+1;
        const ole = [0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1].every((value,i)=>prefix[i]===value);
        if (!zip && !ole) throw new Error('mediaAttachmentUnexpected');
    }
    track.ext = pdf ? 'pdf' : track.responseExt;
}
async function receivedImage(file,attempt,signal) {
    const prefix=new Uint8Array(await file.slice(0,512).arrayBuffer());
    const tag=String.fromCharCode(...prefix);
    if (!file.size || /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|[\[{])/i.test(tag)) throw sourceError('mediaUnexpectedResponse');
    const mime=SnagFormat.imageMime(prefix) || attempt.mime || file.type;
    const ext=SnagFormat.extension({type:mime,ext:attempt.ext});
    if (attempt.upgrade && (!ext || /^(?:png|jpe?g|webp|gif|avif|bmp|ico)$/i.test(ext))) {
        // DOM image decoding can wait for a visible frame in an offscreen document.
        try {
            const bitmap=await createImageBitmap(file.slice(0,file.size,mime),{resizeWidth:1,resizeHeight:1});
            bitmap.close();
        } catch { signal.throwIfAborted(); throw sourceError('mediaUnexpectedResponse'); }
    }
    return {ext:ext || 'bin',type:mime?.startsWith('image/') ? mime : ''};
}
function runCodec(message,signal) {
    signal.throwIfAborted();
    return new Promise((resolve,reject) => {
        const worker = new Worker('js/media-worker.js');
        const stop = () => { signal.removeEventListener('abort',abort); worker.terminate(); };
        const abort = () => { stop(); reject(signal.reason); };
        signal.addEventListener('abort',abort,{once:true});
        worker.onmessage = ({data}) => { stop(); if (data.error) reject(new Error(data.error)); else resolve(data); };
        worker.onerror = () => { stop(); reject(new Error('mediaBadFile')); };
        worker.postMessage(message);
    });
}
async function receiveTrack(job,index,track,signal,abortParts) {
    if (track.imageVersions?.length || track.kind === 'image' && (track.imageNaming || track.inline)) {
        if (job.ready[index] && track.imageResult) return;
        let failure;
        for (const file of track.imageVersions?.length ? track.imageVersions : [track]) {
            const attempt={...file,imageVersion:true,parts:[{url:file.url}]};
            try {
                await receive(job,index,attempt,signal,abortParts);
                const entry=job.ready[index];
                const bytes=entry instanceof Blob ? entry : await entry.getFile();
                const actual=await receivedImage(bytes,attempt,signal);
                track.ext=actual.ext;
                if (!track.inline) {
                    track.imageResult={url:file.url,type:actual.type};
                    if (file.url !== track.url) track.imageResult.sourceUrl=track.url;
                }
                if (track.imageNaming) {
                    const naming=track.imageNaming;
                    const source={url:attempt.responseUrl || file.url,serverName:attempt.serverName,type:actual.type,ext:actual.ext};
                    if (track.imageResult) track.imageResult.name=SnagImageSources.filename({...source,fallback:''});
                    // Keep a validated name across save failures and persistent batch retries.
                    const fields={...naming,...source,serverName:naming.resolvedName || source.serverName};
                    naming.resolvedName=SnagImageSources.filename({...fields,prefix:''});
                    job.title=job.request.title=naming.prefix ? SnagImageSources.filename(fields) : naming.resolvedName;
                }
                return;
            } catch (error) {
                job.ready[index]=null;
                if (signal.aborted || error.message!=='mediaSourceFailed') throw error;
                failure=error;
            }
        }
        throw failure;
    }
    const keys = new Map();
    try {
        if (track.playlist && !job.totalParts) await retryPart(signal,() => receive(job,index,track,signal,abortParts,keys));
        else await receive(job,index,track,signal,abortParts,keys);
    }
    catch (error) {
        if (signal.aborted || job.batch && [412,429].includes(error.sourceFailure?.status) || error.name === 'QuotaExceededError' || error.message === 'mediaSpace' ||
            track.playlist || track.parts?.length !== 1 || !track.backups?.length) throw error;
        // Alternate URLs all describe the same rendition. Start this input
        // afresh so bytes from separate origins are never stitched together.
        for (const url of track.backups) {
            try { await receive(job,index,{...track,parts:[{url}]},signal,abortParts); return; }
            catch (next) {
                if (signal.aborted || job.batch && [412,429].includes(next.sourceFailure?.status) || next.name === 'QuotaExceededError' || next.message === 'mediaSpace') throw next;
                error = next;
            }
        }
        throw error;
    }
}

async function receiveYouTube(job,signal) {
    const {youtube,mode,windowId} = job.request;
    const quality = {videoId:youtube.videoId,height:youtube.height,fps:youtube.fps,duration:youtube.duration};
    if (job.clip) quality.clipStart = job.clip.start;
    const kinds = mode === 'full' ? ['video','audio'] : [mode];
    const context = {job:job.id,quality,mode,windowId};
    const outputs = new Map();
    let clockShifts;
    let lastProgress = Date.now(), bestTime = 0;
    try {
        for (const [index,kind] of kinds.entries()) {
            const handle = await job.directory.getFileHandle('input-' + index,{create:true});
            outputs.set(kind,{index,handle,writer:await handle.createWritable()});
            job.counts[index] = 0;
        }
        job.segmentProgress = 0; notify(true);
        await bridge('segmentsOpen',context);
        while (true) {
            signal.throwIfAborted();
            const part = await bridge('segmentsPull',context);
            if (part.error) throw new Error(part.error);
            for (const [kind,serial] of Object.entries(part.serials || {})) {
                const out = outputs.get(kind);
                if (!out || out.serial === serial) continue;
                await out.writer.truncate(0); await out.writer.seek(0);
                out.serial = serial; job.counts[out.index] = 0;
            }
            if (part.block) {
                const out = outputs.get(part.block.kind);
                if (!out?.serial || part.block.data.length > 720000) throw new Error('mediaBadFile');
                const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(part.block.data) : Uint8Array.from(atob(part.block.data),c=>c.charCodeAt(0));
                await out.writer.write(bytes);
                lastProgress = Date.now();
                job.counts[out.index] += bytes.length;
            }
            if (part.frontier > bestTime) { bestTime = part.frontier; lastProgress = Date.now(); }
            if (part.frontier != null) job.segmentProgress = Math.min(99,Math.floor(100*part.frontier/quality.duration));
            notify();
            if (part.done) {
                if (job.clip) {
                    if (!Array.isArray(part.clockShifts) || part.clockShifts.length !== kinds.length || !part.clockShifts.every(Number.isFinite))
                        throw new Error('mediaSegmentIncomplete');
                    clockShifts = part.clockShifts;
                }
                break;
            }
            if (Date.now()-lastProgress > 120000) throw new Error('mediaSegmentIncomplete');
            if (!part.block) await wait(200);
        }
        for (const out of outputs.values()) {
            if (!job.counts[out.index]) throw new Error('mediaSegmentIncomplete');
            await out.writer.close(); out.writer = null;
            job.ready[out.index] = out.handle;
        }
        job.plan = {tracks:kinds.map((kind,i)=>({kind,size:job.counts[i]})),copy:false};
        if (job.clip) job.plan.clip = {...job.clip,duration:quality.duration,strategy:'full',clockShifts};
    } catch (error) {
        for (const out of outputs.values()) {
            await out.writer?.abort().catch(()=>{});
            await remove(job.directory,'input-' + out.index).catch(()=>{});
        }
        job.ready = []; job.counts = [];
        throw error;
    } finally {
        await bridge('segmentsClose',context).catch(()=>{});
    }
}
const manifestFallback = new Set(['mediaSourceFailed','mediaBadFile','mediaNoAudio','mediaNoVideo','mediaSegmentQuality','mediaSegmentIncomplete']);
const clipFallback = new Set(['mediaClipRangeUnavailable','mediaBadFile','mediaNoAudio','mediaNoVideo','mediaSegmentIncomplete']);
async function youtubeManifest(request,signal) {
    function mediaUrl(value) {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password || !/(^|\.)googlevideo\.com$/i.test(url.hostname))
            throw new Error('mediaBadFile');
        return url.href;
    }
    const read = file => withNetworkTimeout(signal,'mediaPlaylistReadFailed',(s,touch)=>readList({...file,url:mediaUrl(file.url)},s,touch));
    for (const source of (request.youtube.manifests || []).slice(0,2)) {
        if (!['dash','hls'].includes(source.playlist)) continue;
        try {
            const quality = request.mode === 'audio' ? {...request.youtube,codec:undefined} : request.youtube;
            const file = {playlist:source.playlist,url:mediaUrl(source.url),kind:'video',quality};
            const plan = await MediaSources.plan({...request,files:[file]},read);
            for (const track of plan.tracks) for (const part of track.parts) mediaUrl(part.url);
            return {...plan,copy:false,youtubeManifest:true};
        } catch (error) {
            signal.throwIfAborted();
            if (['mediaProtected','mediaLive','mediaClipInvalid'].includes(error.message)) throw error;
        }
    }
}
function outputName(name,ext,clip,language) {
    const suffix = /^[a-z0-9]{1,8}$/i.test(ext || '') ? ext : 'mp4';
    const input = String(name || 'media');
    const lastExtension = /\.([a-z0-9]{1,8})$/i.exec(input)?.[1];
    const replaceExtension = lastExtension && (lastExtension.toLowerCase() === suffix.toLowerCase() ||
        /^(mp4|m4[avs]|webm|mov|mkv|mp3|flac|aac|wav|ogg|ts|m3u8|mpd|jpe?g|webp|avif|png|gif|svg|ico|bmp|tiff?|jxl|heic)$/i.test(lastExtension));
    const marker = clip ? ' '+MediaClip.marker(clip) : language ? '.'+language : '';
    let stem = (replaceExtension ? input.slice(0,-lastExtension.length-1) : input)
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().slice(0,marker ? 148-suffix.length-marker.length : 145).replace(/[\s.]+$/,'') || 'media';
    if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(stem)) stem = '_' + stem;
    return stem + marker + '.' + suffix;
}
function attachmentName(title,track) {
    if (!track.attachment) {
        // Captured files keep the name (including an absent extension) that the normal download would use.
        const suffix = /\.[a-z\d_-]{1,32}$/i.exec(title)?.[0] || '';
        const stem = SnagFolders.component(suffix ? title.slice(0,-suffix.length) : title) || 'file';
        return stem.slice(0,150-suffix.length).trimEnd() + suffix;
    }
    const name = track.useResponseName && track.responseName || title;
    const suffix = /\.([a-z\d]{1,8})$/i.exec(name)?.[1];
    const replace = suffix && (suffix.toLowerCase()===track.ext || SnagFormat.attachmentMime(suffix.toLowerCase()));
    const clean = SnagFolders.component(replace ? name.slice(0,-suffix.length-1) : name) || 'file';
    return clean.slice(0,149-track.ext.length).trimEnd() + '.' + track.ext;
}
async function save(job,file,name,signal) {
    const bytes = file instanceof Blob ? file : await file.getFile();
    const destination = job.request.destination;
    const input = job.request.files?.[0];
    const target = input?.kind === 'image' && input.templateDirectory ?
        {...destination,path:SnagFolders.relative([destination?.path,input.templateDirectory].filter(Boolean).join('/'))} : destination;
    job.savedDestination = {folder:target?.handle?.name || '',path:target?.path || ''};
    signal.throwIfAborted();
    job.state = 'saving'; notify(true);
    if (target?.handle) {
        try { job.filename = await SnagFolders.write(target.handle,target.path,name,bytes,signal); }
        catch (error) { signal.throwIfAborted(); throw new Error(error.name === 'NotAllowedError' ? 'mediaFolderAccess' : 'mediaSaveFailed'); }
        return;
    }
    if (target?.path) name = SnagFolders.filename(target.path,name);
    // OPFS entries have names like "output" and usually no media type. Set the
    // type on a disk-backed slice so the browser keeps the requested extension.
    const types = {mp4:'video/mp4',m4a:'audio/mp4',m4s:'video/iso.segment',mov:'video/quicktime',webm:'video/webm',
        mkv:'video/x-matroska',mka:'audio/x-matroska',mp3:'audio/mpeg',aac:'audio/aac',flac:'audio/flac',wav:'audio/wav',
        opus:'audio/ogg',ogg:'audio/ogg',ts:'video/mp2t',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',
        webp:'image/webp',avif:'image/avif',gif:'image/gif',svg:'image/svg+xml',pdf:'application/pdf'};
    const suffix = name.split('.').at(-1).toLowerCase();
    const type = types[suffix] || (job.attachment && SnagFormat.attachmentMime(suffix)) || bytes.type || 'application/octet-stream';
    const url = URL.createObjectURL(bytes.slice(0,bytes.size,type));
    let id;
    try {
        signal.throwIfAborted();
        id = await bridge('save',{url,name,saveAs:job.request.saveAs});
        job.fileId = id;
        notify(true);
        // The terminal event may race the download() callback on tiny files.
        const changed = new Promise(resolve => saves.set(id,resolve));
        const item = await bridge('downloadState',{id});
        let event = item?.state === 'in_progress' ? null : item;
        const cancelled = () => bridge('cancelSave',{id}).catch(() => {});
        signal.addEventListener('abort',cancelled,{once:true});
        if (signal.aborted) cancelled();
        try {
            if (!event) event = await changed;
            if (event.state !== 'complete') throw new Error(event.error === 'USER_CANCELED' || signal.aborted ? 'mediaCancelled' : 'mediaSaveFailed');
            const saved = event.filename ? event : await bridge('downloadState',{id}).catch(() => null);
            job.filename = saved?.filename || name;
        } finally { signal.removeEventListener('abort',cancelled); }
    } finally { saves.delete(id); URL.revokeObjectURL(url); }
}
async function readDanmaku(job,signal) {
    job.danmakuProgress = '0';
    notify(true);
    try {
        const rows = await BiliDanmaku.read(job.request.danmaku,signal,(n,total) => {
            job.danmakuProgress = n+'/'+total;
            notify();
        });
        if (!rows.some(DanmakuASS.displayable)) throw new Error('mediaDanmakuEmpty');
        return rows;
    } finally {
        delete job.danmakuProgress;
        notify();
    }
}
async function prepareOutput(job,signal,tryManifest,extras = {}) {
    const req = job.request;
    // Check for comments before starting a large media transfer. A standalone
    // subtitle has no media plan and never opens a media URL or starts FFmpeg.
    let comments, subtitles;
    function omitEmptyDanmaku(error) {
        if (!job.batch || !job.allowEmptyDanmaku || error.message !== 'mediaDanmakuEmpty') throw error;
        comments = undefined;
        job.notice = job.notice ? 'batchMissingTracks' : 'batchNoDanmaku';
        if (!subtitles?.length) req.mode = 'full';
    }
    if (req.subtitles) {
        subtitles = extras.subtitles ??= await BiliSubtitles.read(req.subtitles,signal,req.mode === 'mkv');
        if (req.mode === 'srt') {
            const {lang,title,text} = subtitles[0];
            job.title = req.title+' · '+title;
            return {output:new Blob([text],{type:'application/octet-stream'}),ext:'srt',language:lang};
        }
    }
    if (req.danmaku) {
        comments = extras.comments ??= await readDanmaku(job,signal).catch(omitEmptyDanmaku);
        if (req.mode === 'ass') {
            const {text,count} = DanmakuASS.render(comments,req.danmaku);
            if (!count) throw new Error('mediaDanmakuEmpty');
            return {output:new Blob([text],{type:'application/octet-stream'}),ext:'ass'};
        }
    }
    const request = req.clip ? {...req,forceFullClip:job.forceFullClip,clipPreroll:job.clipPreroll,clipFromStart:job.clipFromStart} : req;
    job.directory ||= await root.getDirectoryHandle(job.id,{create:true});
    const inline = req.files[0];
    if (inline?.inline && !inline.local) {
        inline.local = await (await fetch(inline.url,{signal})).blob();
        inline.size = inline.local.size;
    }
    if (req.youtube && !job.plan) {
        if (tryManifest) job.plan = await youtubeManifest(request,signal);
        if (!job.plan && req.youtube.codec && req.mode !== 'audio') throw new Error('mediaCodecUnavailable');
        if (!job.plan) {
            if (req.clip) { job.clipStrategy='full'; notify(true); }
            await receiveYouTube(job,signal);
        }
    }
    const refresh = job.plan?.refreshIndex;
    const plan = job.plan && !refresh ? job.plan : await MediaSources.plan(request,file =>
        withNetworkTimeout(signal,'mediaPlaylistReadFailed',(s,touch) => readList(file,s,touch)));
    if (req.clip) {
        plan.clip ||= {...req.clip,duration:req.duration || req.youtube?.duration,strategy:'full'};
        if (!job.forceFullClip && !req.youtube && (refresh || !job.ready.some(Boolean))) await indexedClipPlan(plan,req.clip,signal,request);
        if (refresh) {
            if (job.ready.some((file,i)=>file && !sameIndexedInput(job.plan,plan,i))) {
                await discard(job);
                job.directory = await root.getDirectoryHandle(job.id,{create:true});
            }
            job.sizes = [];
        }
        job.clipStrategy=plan.clip.strategy;
    }
    job.plan = plan;
    const tracks = plan.tracks;
    const parts = tracks.every(t => t.playlist) ? tracks.reduce((n,t) => n+t.parts.length,0) : 0;
    job.totalParts = parts > 1 ? parts : 0;
    job.partCounts = tracks.map((t,i) => job.totalParts && job.ready[i] ? t.parts.length : 0);
    job.sizes = tracks.map((t,i) => job.sizes?.[i] || Number(t.size) || 0);
    job.total = job.sizes.every(n => n > 0) ? job.sizes.reduce((a,b) => a+b,0) : 0;
    if (req.clip) notify(true);
    await checkSpace(job);
    if (job.totalParts) {
        for (let start = 0; start < tracks.length; start += 4)
            await runWindow(tracks.slice(start,start+4),signal,(t,i,s,abort) => receiveTrack(job,start+i,t,s,abort));
    }
    else if (job.batch) {
        await runWindow(tracks,signal,(track,i,s,abort) => receiveTrack(job,i,track,s,abort));
    } else {
        const transfers = await Promise.allSettled(tracks.map((t,i) => receiveTrack(job,i,t,signal)));
        const failure = transfers.find(r => r.status === 'rejected');
        if (failure) throw failure.reason;
    }
    signal.throwIfAborted();
    let output = job.ready[0], ext = tracks[0].ext || 'mp4', codec;
    if (!job.plan.copy || req.clip) {
        job.state = 'processing'; notify(true);
        output = await job.directory.getFileHandle('output',{create:true});
        const encode = () => navigator.locks.request('snag-local-codec',{signal},() =>
            runCodec({inputs:job.ready,output,mode:req.mode,paired:tracks.length > 1,audioOnly:tracks.every(t=>t.kind==='audio'),
                comments,subtitles,danmaku:req.danmaku && {...req.danmaku,title:req.danmakuTitle || 'Bilibili Danmaku'},
                clip:job.plan.clip && {...job.plan.clip,playerClock:req.clipPlayerClock || !!req.youtube,
                    duration:job.plan.clip.duration || req.duration || req.youtube?.duration},
                expected:req.youtube || (req.clip && req.clipQuality)},signal));
        // The worker alone knows if all comments fall past the last frame.
        // Reuse the downloaded tracks when a batch can keep its other subtitles.
        ({ext,codec} = await encode().catch(error => { omitEmptyDanmaku(error); return encode(); }));
    }
    return {output,ext,codec};
}
async function prepareWithFallback(job,signal) {
    // Raw cues belong to this attempt. A new window needs a fresh render in
    // the worker, but only an explicit retry should fetch the tracks again.
    const extras = {};
    let tryManifest = true;
    for (;;) {
        try { return await prepareOutput(job,signal,tryManifest,extras); }
        catch (error) {
            signal.throwIfAborted();
            const partial = job.plan?.clip && job.plan.clip.strategy !== 'full' && !job.forceFullClip;
            if (partial && error.message === 'mediaClipKeyUnavailable' && !job.clipFromStart) {
                if (job.clipPreroll) job.clipFromStart = true;
                else job.clipPreroll = 8;
            } else if (partial && clipFallback.has(error.message)) {
                job.forceFullClip = true;
            } else if (tryManifest && job.plan?.youtubeManifest && !(job.request.youtube.codec && job.mode !== 'audio') && manifestFallback.has(error.message)) {
                tryManifest = false;
            } else throw error;
            // Input files belong to one plan. Never append bytes from a new window to them.
            await discard(job);
            job.plan = null; job.sizes = []; job.total = 0; job.clipStrategy = undefined;
            job.state = 'downloading'; notify(true);
        }
    }
}
async function processJob(job) {
    const signal = job.controller.signal, req = job.request;
    try {
        await bridge('dirty');
        signal.throwIfAborted();
        const result = await prepareWithFallback(job,signal);
        const outputFile = result.output instanceof Blob ? result.output : await result.output.getFile();
        const track = job.plan?.tracks[0];
        const name = job.attachment ? attachmentName(req.title,track) :
            track?.imageNaming?.resolvedName ? req.title : outputName(req.title,result.ext,req.clip,result.language);
        await save(job,outputFile,name,signal);
        job.result = {size:outputFile.size,ext:result.ext,codec:result.codec};
        if (job.plan?.tracks?.[0]?.imageResult) job.result.image=job.plan.tracks[0].imageResult;
        await forgetImageRetry(job);
        await discard(job);
        job.state = 'done'; job.expires = Date.now() + retention;
        for (const tab of job.legacyTabs || []) MediaLegacy.receipt(tab,null,'done');
        job.request = job.plan = null;
    } catch (error) {
        job.fileId = null;
        if (signal.aborted || error.message === 'mediaCancelled' || /user.*cancel|cancel.*user/i.test(error.message)) {
            await forgetImageRetry(job);
            await discard(job); jobs.delete(job.id);
        } else {
            const key = error.name === 'QuotaExceededError' ? 'mediaSpace' : error.message;
            const failure = /^media[A-Z]/.test(key) ? key : 'mediaSourceFailed';
            if (job.directory) await remove(job.directory,'output').catch(() => {});
            if (req.youtube || req.files[0]?.playlist && !job.ready.some(Boolean)) {
                await discard(job);
                // An explicit retry can read a fresh manifest when no completed track depends on the old plan.
                job.plan = null; job.sizes = []; job.total = 0;
            }
            if (!retryable.has(failure)) {
                await forgetImageRetry(job);
                await discard(job);
                job.request = job.plan = null;
            }
            if (job.imageBatch && job.request) job.retryStored = await ImageBatchRetries.remember(job).catch(() => false);
            // A sidebar can poll while cleanup is pending. Expose the final
            // state only when both retained bytes and retryability are settled.
            job.error = failure;
            job.sourceFailure = error.sourceFailure;
            job.state = 'failed'; job.expires = Date.now()+retention;
        }
    } finally {
        job.task = null;
        if (job.expires) job.expiryTimer = setTimeout(() => reap().catch(console.warn),Math.max(0,job.expires - Date.now()));
        drainQueue();
        notify(true);
    }
}
function validateRequest(req) {
    if (!['full','audio','video','ass','mkv','srt','gif'].includes(req?.mode) || !Array.isArray(req.files) || req.files.length > 2) throw new Error('mediaBadFile');
    if (req.mode === 'gif') {
        const [file] = req.files;
        if (req.files.length !== 1 || file?.kind !== 'video' || !SnagFormat.xGifId(file.url) || file.playlist ||
            file.local || file.recording || file.parts || file.backups?.length || req.clip || req.youtube || req.imageBatch)
            throw new Error('mediaBadFile');
    }
    if (['mkv','ass','srt'].includes(req.mode)) {
        const cid = req.danmaku?.cid || req.subtitles?.cid;
        if (!/^[1-9]\d{0,18}$/.test(cid) || (req.clip != null && req.mode !== 'mkv') || req.youtube || req.imageBatch ||
            req.danmaku && (req.mode === 'srt' || req.danmaku.cid !== cid) ||
            req.subtitles && (req.mode === 'ass' || req.subtitles.cid !== cid || !Array.isArray(req.subtitles.ids) ||
                !req.subtitles.ids.length || req.subtitles.ids.length > (req.mode === 'srt' ? 1 : 32)) ||
            req.files.some(f=>!['video','audio'].includes(f?.kind) || f.playlist || f.local || f.recording)) throw new Error('mediaBadFile');
        if (req.mode !== 'mkv') {
            if (req.files.length) throw new Error('mediaBadFile');
            return;
        }
        if (!req.files.some(f=>f.kind === 'video')) throw new Error('mediaBadFile');
    } else if (req.danmaku || req.subtitles) throw new Error('mediaBadFile');
    if (req.clip != null && (!MediaClip.valid(req.clip,req.duration || req.youtube?.duration) || req.imageBatch ||
        req.files.some(f => !['video','audio'].includes(f?.kind)))) throw new Error('mediaClipInvalid');
    if (req.youtube) {
        const q = req.youtube;
        if (req.files.length || !/^[\w-]{11}$/.test(q.videoId) || !Number.isInteger(q.height) || q.height < 1 || q.height > 16384 ||
            !Number.isFinite(q.fps) || q.fps < 0 || q.fps > 240 || !Number.isFinite(q.duration) || q.duration <= 0 ||
            (q.manifests != null && (!Array.isArray(q.manifests) || q.manifests.length > 2))) throw new Error('mediaBadFile');
    } else if (!req.files.length || req.files.some(f => !f || !f.local && !f.recording && !/^https?:\/\//i.test(f.url) &&
        !(f.kind === 'image' && f.inline && /^data:image\/[\w.+-]+;base64,/i.test(f.url)))) {
        throw new Error('mediaBadFile');
    }
}
function drainQueue() {
    let active = [...jobs.values()].filter(job => job.task).length;
    for (const job of waitingJobs) {
        if (active >= MAX_ACTIVE_JOBS) break;
        waitingJobs.delete(job);
        job.state = 'downloading';
        job.controller = new AbortController();
        job.task = processJob(job);
        active++;
    }
}
function queue(job) {
    clearTimeout(job.expiryTimer);
    job.state = 'queued'; job.error = null; job.sourceFailure = null; job.expires = 0;
    job.segmentProgress = undefined;
    job.clipStrategy = job.plan?.clip?.strategy;
    waitingJobs.add(job);
}
function enqueue(job) {
    queue(job);
    drainQueue();
    notify(true);
    return view(job);
}
function sameClip(a,b) {
    return a?.start === b?.start && a?.end === b?.end;
}
// The network capture and the player's DASH list refresh independently.
// Keep the card's new signature if the player still reports the failed URL.
function retryClipFile({playerSource,...file},previous) {
    if (!playerSource || playerSource.url === previous.url && file.url !== previous.url) return file;
    const {url,initRange,indexRange} = playerSource;
    file.url = MediaSources.address(url);
    file.backups = file.backups?.filter(backup=>backup !== file.url);
    if (initRange && indexRange) Object.assign(file,{initRange,indexRange});
    return file;
}
function sameExtras(a,b) {
    return a?.danmaku?.cid === b.danmaku?.cid && a?.subtitles?.cid === b.subtitles?.cid &&
        JSON.stringify(a?.subtitles?.ids) === JSON.stringify(b.subtitles?.ids);
}
function activeCopy(request) {
    return [...jobs.values()].find(j => j.tabId === request.tabId && j.key === request.key && j.mode === request.mode && j.request?.imageBatch === request.imageBatch &&
        sameExtras(j.request,request) && sameClip(j.clip,request.clip) && (j.task || j.state === 'queued'));
}
function newJob(req,id = 'job-' + crypto.randomUUID()) {
    const {key,title,tabId,windowId,mode,sourceUrl,sourceIncognito,imageBatch,batchTitle,replacesFileId} = req;
    const savedDestination = {folder:req.destination?.handle?.name || '',path:req.destination?.path || ''};
    const job = {id,key,title,tabId,windowId,mode,sourceUrl,sourceIncognito,imageBatch,batchTitle,replacesFileId,savedDestination,request:req,ready:[],counts:[]};
    // Keep only the part and track IDs for the sidebar, never subtitle URLs.
    if (mode === 'mkv') job.trackOptions = {cid:req.danmaku?.cid || req.subtitles.cid,comments:!!req.danmaku,
        tracks:(req.subtitles?.ids || []).map(id=>({id}))};
    if (req.clip) {
        job.clip = req.clip;
        job.title = [title,MediaClip.marker(req.clip)].filter(Boolean).join(' ');
    }
    jobs.set(id,job);
    return job;
}
async function startImageBatch(req) {
    if (!req?.imageBatch || !Array.isArray(req.items) || !req.items.length) throw new Error('mediaBadFile');
    if (acceptedImageBatches.has(req.imageBatch)) return req.imageBatch;
    const destination = await SnagFolders.resolve(req.destination);
    const needsPermission = destination?.handle && !await SnagFolders.permission(destination.handle);
    const {tabId,windowId,sourceUrl,sourceIncognito,imageBatch,batchTitle} = req;
    const requests = req.items.map(item => {
        const request = {key:item.key,title:item.title,files:[item.file],mode:'full',saveAs:false,destination,
            tabId,windowId,sourceUrl,sourceIncognito,imageBatch,batchTitle};
        validateRequest(request);
        if (item.file.kind !== 'image') throw new Error('mediaBadFile');
        return request;
    });
    // Resolving a shared folder is asynchronous. Two deliveries of the same confirmation
    // can overlap there; admission and creation of every row below happen in one turn.
    if (acceptedImageBatches.has(imageBatch)) return imageBatch;
    acceptedImageBatches.add(imageBatch);
    const batchJobs = requests.map(request=>newJob(request));
    if (needsPermission) {
        for (const job of batchJobs) Object.assign(job,{state:'failed',error:'mediaFolderAccess',expires:Date.now()+retention});
        await Promise.all(batchJobs.map(async job=>{
            job.retryStored = await ImageBatchRetries.remember(job).catch(() => false);
        }));
        notify(true);
        return {needsPermission:true,keys:batchJobs.map(job=>job.id)};
    }
    for (const job of batchJobs) queue(job);
    drainQueue();
    notify(true);
    return imageBatch;
}
async function startAttachmentBatch(req) {
    if (!Array.isArray(req?.items) || !req.items.length) throw new Error('mediaBadFile');
    const destination = await SnagFolders.resolve(req.destination);
    const permitted = !destination?.handle || await SnagFolders.permission(destination.handle);
    const {tabId,windowId,sourceUrl,sourceIncognito,saveAs} = req;
    const requests = req.items.map(({id,key,title,file}) => {
        if (!jobName.test(id) || typeof file?.attachment!=='boolean' || file.kind!=='other' || !/^https?:\/\//i.test(file.url) ||
            !/^[a-z\d]{1,8}$/i.test(file.ext)) throw new Error('mediaBadFile');
        const request = {key,title,files:[file],mode:'full',saveAs,destination,tabId,windowId,sourceUrl,sourceIncognito};
        validateRequest(request);
        return {id,request};
    });
    for (const {id,request} of requests) {
        if (jobs.has(id)) continue;
        const job = newJob(request,id);
        job.attachment = true;
        if (permitted) queue(job);
        else Object.assign(job,{state:'failed',error:'mediaFolderAccess',expires:Date.now()+retention});
    }
    drainQueue();
    notify(true);
}
async function failedImages(batch,ids) {
    if (!Array.isArray(ids) || !ids.length) return [];
    const stored = new Map((await ImageBatchRetries.rows(batch)).map(row=>[row.id,row]));
    const failed = [];
    for (const id of new Set(ids)) {
        const job = jobs.get(id);
        if (job) {
            if (job.imageBatch === batch && job.state === 'failed' && !job.task && job.request) failed.push(job);
        } else if (stored.has(id)) {
            const restored = newJob(stored.get(id).request,id);
            Object.assign(restored,{state:'failed',retryStored:true,expires:Date.now()+retention});
            failed.push(restored);
        }
    }
    return failed;
}
async function cancelImageBatch(id) {
    if (typeof id !== 'string' || !id) throw new Error('mediaBadFile');
    const stopped = [];
    // Detach every waiting member before an aborted worker can start its successor.
    for (const job of jobs.values()) {
        if (job.imageBatch !== id) continue;
        if (waitingJobs.delete(job)) {
            jobs.delete(job.id);
            stopped.push(forgetImageRetry(job).then(() => discard(job)));
        } else if (job.task) {
            job.controller.abort();
            stopped.push(job.task);
        }
    }
    if (stopped.length) {
        notify(true);
        await Promise.all(stopped);
    }
}
async function imageBatchControl(m) {
    const failed = await failedImages(m.id,m.keys);
    if (m.op === 'imageBatchFolder') {
        const handle = failed.find(job=>job.request.destination?.handle)?.request.destination.handle;
        return handle && SnagFolders.issueTicket(handle);
    }
    let count = 0;
    for (const job of failed) {
        if (job.state !== 'failed' || job.task) continue;
        if (m.browserFallback) job.request.destination = {path:''};
        queue(job); count++;
    }
    drainQueue();
    notify(true);
    return count;
}
const withImageBatch = (id,fn) => navigator.locks.request('snag-images-'+id,fn);

async function releaseFinishedRecord({id,imageIds}) {
    if (!BiliBatches.clearFinished(id)) return false;
    const members = () => imageIds ? [...jobs.values()].filter(job => job.imageBatch === id) :
        jobs.has(id) ? [jobs.get(id)] : [];
    const finished = job => ['done','failed','cancelled'].includes(job.state);
    // A failure can be visible while its retry files are still being closed.
    const settling = members().filter(job => finished(job) && job.task);
    if (settling.length) await Promise.all(settling.map(job => job.task));
    const current = members();
    if (current.some(job => !finished(job) || job.task || job.releasing)) return false;
    for (const job of current) job.releasing = true;
    try {
        const missing = new Set(imageIds || [id]);
        for (const job of current) {
            await discard(job,true);
            if (!garbage.get(root).has(job.id)) missing.delete(job.id);
        }
        // A cancelled or expired job may already have left memory before disk cleanup finished.
        for (const name of missing) if (jobName.test(name)) {
            await remove(root,name,true);
            garbage.get(root).delete(name);
        }
        if (imageIds) {
            await ImageBatchRetries.forget(id);
            acceptedImageBatches.delete(id);
        }
        for (const job of current) {
            jobs.delete(job.id);
            clearTimeout(job.expiryTimer);
        }
        return true;
    } finally {
        for (const job of current) delete job.releasing;
    }
}
async function releaseHistory(records) {
    const retained = [];
    let failed = false;
    for (const record of records) {
        const clear = () => releaseFinishedRecord(record);
        try {
            if (await (record.imageIds ? withImageBatch(record.id,clear) : clear())) continue;
        } catch (error) {
            failed = true;
            console.warn(error);
        }
        retained.push(record.id);
    }
    return {retained,failed,snapshot:publishJobs()};
}
async function command(m) {
    await initialized;
    if (m.op === 'ping') return;
    if (m.op === 'saved') { saves.get(m.id)?.(m); return; }
    if (m.op === 'legacy') return MediaLegacy.receive(m.data);
    if (m.op === 'list') return jobViews();
    if (m.op === 'historySnapshot') return historySnapshot();
    if (m.op === 'releaseHistory') return releaseHistory(m.records);
    if (m.op === 'catalog') return BiliAPI.catalog(m.request);
    if (m.op === 'subtitles') {
        const signal = AbortSignal.timeout(20000);
        const source = m.request?.batchItem ? await BiliAPI.subtitleSource(m.request.batchItem,signal) : m.request;
        return BiliSubtitles.list(source,signal);
    }
    if (m.op === 'imagePreview') return sendImagePreview(m.request);
    if (m.op === 'attachmentBatchStart') return startAttachmentBatch(m.request);
    if (m.op === 'imageBatchStart') return withImageBatch(m.request.imageBatch,() => startImageBatch(m.request));
    if (m.op === 'imageBatchCancel') return withImageBatch(m.id,() => cancelImageBatch(m.id));
    if (m.op === 'imageBatchRetry' || m.op === 'imageBatchFolder') return withImageBatch(m.id,() => imageBatchControl(m));
    if (m.op === 'batchStart') return BiliBatches.start(m.request);
    if (m.op === 'batchControl') return BiliBatches.control(m);
    if (m.op === 'start') {
        const req = m.request;
        validateRequest(req);
        req.destination = await SnagFolders.resolve(req.destination);
        const duplicate = activeCopy(req);
        if (duplicate) return view(duplicate);
        return enqueue(newJob(req));
    }
    const job = jobs.get(m.id);
    if (!job || job.releasing) return;
    const canRetry = job.request && job.state === 'failed' && !job.task && job.expires > Date.now();
    if (m.op === 'retryFolder' && canRetry && job.error === 'mediaFolderAccess' && job.request.destination?.handle)
        return SnagFolders.issueTicket(job.request.destination.handle);
    if (m.op === 'retry' && canRetry) {
        const req = m.request;
        if (req != null) {
            validateRequest(req);
            if (req.key !== job.key || req.mode !== job.mode || req.tabId !== job.tabId || !sameClip(req.clip,job.clip) ||
                !sameExtras(job.request,req)) throw new Error('mediaBadFile');
        }
        const destination = req && await SnagFolders.resolve(req.destination);
        if (jobs.get(m.id) !== job || job.releasing || job.state !== 'failed' || job.expires <= Date.now()) return;
        const duplicate = activeCopy(job.request);
        if (duplicate) return view(duplicate);
        // Direct Bilibili inputs can refresh expired URLs while keeping a completed
        // stream at the same index. The part, video key and chosen tracks match above.
        const refreshPair = req?.mode === 'mkv' && req.files.length === job.request.files.length &&
            req.files.every((file,i)=>file.kind === job.request.files[i].kind);
        const retained = job.ready.some(Boolean);
        if (req && (!retained || refreshPair)) {
            const files = refreshPair && req.clip ? req.files.map((file,i)=>retryClipFile(file,job.request.files[i])) : req.files;
            job.request = {...req,files,destination};
            if (retained && req.clip && job.plan?.clip && job.plan.clip.strategy !== 'full') {
                // Keep the plan and its files together until the replacement
                // is known. A save-only retry needs no new media requests.
                job.plan.refreshIndex = job.plan.tracks.some((_,i)=>!job.ready[i]);
            } else {
                job.plan = null; job.sizes = []; job.total = 0;
            }
        } else if (req) Object.assign(job.request,{destination,saveAs:req.saveAs});
        else if (job.error === 'mediaFolderAccess' && m.browserFallback) Object.assign(job.request,{destination:{path:''},saveAs:false});
        return enqueue(job);
    }
    if (m.op === 'cancel' || m.op === 'clear') {
        if (!job.task) {
            waitingJobs.delete(job); jobs.delete(job.id); clearTimeout(job.expiryTimer);
            await forgetImageRetry(job);
            await discard(job); notify(true); return;
        }
        job.controller.abort();
        await job.task;
        if (job.state !== 'done') { jobs.delete(job.id); await discard(job); notify(true); }
    }
}
chrome.runtime.onMessage.addListener((m,sender,reply) => {
    if (m.mediaTarget !== 'host' || sender.id !== chrome.runtime.id || sender.tab || sender.url?.includes('/sidebar.html')) return;
    command(m).then(value => reply({ok:true,value}),error => reply({ok:false,error:error.message}));
    return true;
});
