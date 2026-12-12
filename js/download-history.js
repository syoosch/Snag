'use strict';

// The background owns one record per logical file. Image batches are grouped
// when read, so updating one image never rewrites the whole album on disk.
const SnagDownloadHistory = (() => {
    const panel = chrome.runtime.getURL('sidebar.html'), host = chrome.runtime.getURL('media-host.html');
    const privateContext = !!chrome.extension?.inIncognitoContext;
    const terminal = state => ['done','failed','cancelled','interrupted','handedOff'].includes(state);
    const entries = new Map(), pending = new Set(), checkpoints = new Map();
    const revisions = new Map();
    const live = new Set(), savingUrls = new Set(), savingIds = new Set();
    const nativeId = id => 'browser-' + id;
    let db, notifyTimer, diskCheckTimer;
    const pendingDiskChecks = new Set();

    function source(address) {
        try {
            const url = new URL(address);
            if (!['https:','http:'].includes(url.protocol)) return {};
            // Keep ordinary page identities without retaining credentials, CDN
            // signatures, private player parameters or fragments in history.
            const safe = new URL(url.origin);
            safe.pathname = url.pathname;
            for (const name of ['v','p','id','illust_id']) {
                const value = url.searchParams.get(name);
                if (value && /^[\w-]{1,64}$/.test(value)) safe.searchParams.set(name,value);
            }
            return {sourceUrl:safe.href,site:url.hostname};
        } catch { return {}; }
    }
    function notify() {
        if (!notifyTimer) notifyTimer = setTimeout(() => {
            notifyTimer = null;
            chrome.runtime.sendMessage({downloadHistory:'updated'}).catch(() => {});
        },100);
    }
    function load() {
        if (privateContext) return Promise.resolve();
        return new Promise((resolve,reject) => {
            const open = indexedDB.open('snag-download-history',1);
            open.onupgradeneeded = () => open.result.createObjectStore('entries',{keyPath:'id'});
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                db = open.result;
                const read = db.transaction('entries').objectStore('entries').getAll();
                read.onerror = () => reject(read.error);
                read.onsuccess = () => { for (const row of read.result) entries.set(row.id,row); resolve(); };
            };
        });
    }
    function flush() {
        if (!db || !pending.size) return;
        const ids = [...pending];
        return new Promise((resolve,reject) => {
            const tx = db.transaction('entries','readwrite'), rows = tx.objectStore('entries');
            for (const id of ids) {
                const row = entries.get(id);
                if (row && !row.private) rows.put(row); else rows.delete(id);
            }
            tx.oncomplete = () => { for (const id of ids) pending.delete(id); resolve(); };
            tx.onabort = () => reject(tx.error);
        });
    }
    function put(row,checkpoint = false) {
        const previouslyPublic = entries.get(row.id)?.private === false;
        entries.set(row.id,row);
        if (!privateContext && row.private && previouslyPublic) pending.add(row.id);
        if (checkpoint || Date.now() - (checkpoints.get(row.id) || 0) > 15000) {
            if (!privateContext && !row.private) pending.add(row.id);
            checkpoints.set(row.id,Date.now());
        }
    }
    function drop(id) {
        if (!entries.has(id)) return;
        if (!entries.get(id).private && !privateContext) pending.add(id);
        entries.delete(id); checkpoints.delete(id);
    }
    function fields(obj,names) {
        return Object.fromEntries(names.filter(k => obj?.[k] != null).map(k => [k,obj[k]]));
    }
    const progress = ['mode','error','total','bytes','fileId','filename','totalParts','completedParts','segmentProgress','danmakuProgress','expires','clip','clipStrategy'];
    function jobFields(job) {
        const info = fields(job,progress);
        if (job.destination) info.destination = fields(job.destination,['folder','path']);
        if (job.result) info.result = fields(job.result,['size','ext','codec']);
        if (job.sourceFailure) info.sourceFailure = fields(job.sourceFailure,['stage','status','reason']);
        return info;
    }
    function hostRow(job,imageIndex) {
        const old = entries.get(job.id);
        if (old?.cleared) {
            // A deliberate retry revives this job after its previous entry
            // was removed. Repeated terminal snapshots must stay removed.
            if (terminal(job.state)) return;
        }
        if (job.replacesFileId != null) drop(nativeId(job.replacesFileId));
        if (job.fileId != null) drop(nativeId(job.fileId));
        const kind = job.imageBatch ? 'image' : job.batch ? 'bili' : 'media';
        const page = source(job.sourceUrl);
        const row = {id:job.id,kind,title:job.title || '',state:job.state,startedAt:old?.startedAt || Date.now(),
            private:privateContext || !!job.sourceIncognito,...page,...jobFields(job)};
        if (!page.site && kind === 'bili') row.site = 'www.bilibili.com';
        if (job.imageBatch) Object.assign(row,{imageBatch:job.imageBatch,batchTitle:job.batchTitle || '',
            imageIndex:old?.imageIndex ?? imageIndex,retryStored:!!job.retryStored});
        if (job.canRetry) row.canRetry = true;
        function keepFileState(file,previous) {
            if (file.fileId == null || file.fileId !== previous?.fileId || previous.exists == null) return;
            file.exists = previous.exists;
            if (previous.filename) file.filename = previous.filename;
        }
        keepFileState(row,old);
        if (job.rows) {
            const saved = new Map(old?.rows?.map(r => [r.fileId,r]));
            row.rows = job.rows.map(r => {
                const item = fields(r,['key','title','state','error','code','notice','quality','codec','audioCodec','size','fileId','filename']);
                if (item.fileId != null) {
                    drop(nativeId(item.fileId));
                    keepFileState(item,saved.get(item.fileId));
                }
                return item;
            });
            Object.assign(row,fields(job,['limit','catalog']));
            if (job.current) {
                row.current = {title:job.current.title,state:job.current.state,...jobFields(job.current)};
                if (job.current.fileId != null) drop(nativeId(job.current.fileId));
            }
        }
        if (terminal(row.state)) row.endedAt = old?.endedAt || Date.now();
        if (JSON.stringify(row) === JSON.stringify(old)) return false;
        const changed = row.state !== old?.state || row.fileId !== old?.fileId || row.filename !== old?.filename ||
            row.retryStored !== old?.retryStored || row.rows && JSON.stringify(row.rows) !== JSON.stringify(old?.rows);
        put(row,changed);
        return true;
    }
    function ingest(snapshot,recovering = false) {
        // A queued progress message can arrive after the host acknowledged a clear.
        if (snapshot) {
            if (snapshot.revision <= (revisions.get(snapshot.instance) || 0)) return;
            revisions.set(snapshot.instance,snapshot.revision);
        }
        const jobs = snapshot?.jobs || [];
        const ids = new Set(), imageCounts = new Map();
        let changed = false;
        for (const job of jobs) {
            ids.add(job.id);
            const index = imageCounts.get(job.imageBatch) || 0;
            if (job.imageBatch) imageCounts.set(job.imageBatch,index + 1);
            if (hostRow(job,index)) changed = true;
        }
        for (const id of recovering ? entries.keys() : live) {
            const row = entries.get(id);
            if (!row) continue;
            if (ids.has(id) || row.kind === 'browser' || row.kind === 'manual') continue;
            if (row.cleared) { drop(id); continue; }
            if (terminal(row.state)) continue;
            // The host removes cancelled jobs immediately. A disappeared host
            // after a browser restart instead means transfer was interrupted.
            const state = recovering ? 'interrupted' : 'cancelled';
            const next = {...row,state,endedAt:Date.now(),canRetry:false};
            if (next.rows) next.rows = next.rows.map(r => ['queued','active'].includes(r.state) ? {...r,state} : r);
            delete next.current;
            put(next,true); changed = true;
        }
        if (ids.size !== live.size || [...ids].some(id => !live.has(id))) changed = true;
        live.clear();
        for (const id of ids) live.add(id);
        if (changed) notify();
    }
    function nativeRow(item,admit = false,metadata = {}) {
        const id = nativeId(item.id), old = entries.get(id);
        if ((!old && !admit) || old?.cleared || savingIds.has(item.id)) return;
        if (item.byExtensionId && item.byExtensionId !== chrome.runtime.id) return;
        if (admit && !old && item.url?.startsWith('blob:') && [...entries.values()].some(row =>
            row.fileId === item.id || row.current?.fileId === item.id || row.rows?.some(r => r.fileId === item.id))) return;
        const state = item.state === 'complete' ? 'done' : item.state === 'interrupted' ?
            item.error === 'USER_CANCELED' ? 'cancelled' : 'interrupted' : item.paused ? 'paused' : 'downloading';
        const file = item.filename || old?.filename || '';
        const parent = source(metadata.sourceUrl || old?.sourceUrl || item.referrer);
        const entry = {id,kind:'browser',fileId:item.id,state,filename:file,sourceUrl:parent.sourceUrl,
            site:parent.site || old?.site || source(item.url).site || '',
            title:metadata.title || old?.title || file.split(/[/\\]/).pop() || '',bytes:item.bytesReceived,total:item.totalBytes,
            size:item.fileSize,canResume:item.canResume,exists:state === 'done' && old?.exists === false ? false : item.exists,error:item.error,
            startedAt:old?.startedAt || Date.parse(item.startTime) || Date.now(),private:!!(privateContext || item.incognito || metadata.sourceIncognito || old?.private)};
        if (terminal(state)) entry.endedAt = Date.parse(item.endTime) || old?.endedAt || Date.now();
        if (JSON.stringify(entry) === JSON.stringify(old)) return false;
        put(entry,state !== old?.state || file !== old?.filename || metadata.title != null || old?.exists !== entry.exists);
        return true;
    }
    async function refreshNative(row) {
        const [item] = await chrome.downloads.search({id:row.fileId});
        if (item) return nativeRow(item);
        if (row.exists !== false || !terminal(row.state)) {
            put({...row,state:terminal(row.state) ? row.state : 'interrupted',endedAt:row.endedAt || Date.now(),canResume:false,exists:false},true);
            return true;
        }
    }
    // Search only the IDs in Snag's journal. A custom folder handle has no
    // browser download ID. Its filename alone says nothing about availability.
    function completedFiles(rows,unknownOnly = false) {
        const ids = new Set();
        for (const row of rows) {
            for (const file of row.rows || [row]) {
                if (file.state !== 'done' || file.exists === false || !Number.isInteger(file.fileId)) continue;
                if (!unknownOnly || file.exists == null) ids.add(file.fileId);
            }
        }
        return ids;
    }
    async function refreshFiles(ids) {
        const results = new Map(), batch = [...ids];
        if (!batch.length) return results;
        // A large album should not enqueue hundreds of IPC requests at once.
        for (let start = 0; start < batch.length; start += 32) {
            await Promise.all(batch.slice(start,start+32).map(async id => {
                try {
                    const [item] = await chrome.downloads.search({id});
                    const saved = item?.state === 'complete' && (!item.byExtensionId || item.byExtensionId === chrome.runtime.id);
                    if (saved && typeof item.exists !== 'boolean') return;
                    results.set(id,{exists:!!(saved && item.exists),filename:saved && item.filename});
                } catch { /* A failed query gives no evidence that the file is missing. */ }
            }));
        }
        function update(file) {
            const result = results.get(file.fileId);
            if (file.state !== 'done' || !result) return file;
            // Chromium can briefly return a stale positive after removeFile.
            // A completed download ID stays removed until a positive onChanged.
            const exists = file.exists !== false && result.exists;
            const filename = result.filename || file.filename;
            if (file.exists === exists && file.filename === filename) return file;
            return {...file,exists,filename};
        }
        for (const row of entries.values()) {
            let next = update(row);
            if (row.rows) {
                const children = row.rows.map(update);
                if (children.some((child,i) => child !== row.rows[i])) next = {...next,rows:children};
            }
            if (next !== row) {put(next,true); notify();}
        }
        return results;
    }
    function checkAfterBrowserScan(ids) {
        for (const id of ids) pendingDiskChecks.add(id);
        if (!pendingDiskChecks.size || diskCheckTimer) return;
        // search() returns cached results and rate-limits disk scans to once
        // every 10s. Give a newly moved file one fresh scan, even if show() or
        // open() signaled success. onChanged delivers the eventual disk result.
        diskCheckTimer = setTimeout(() => {
            diskCheckTimer = null;
            const check = [...pendingDiskChecks];
            pendingDiskChecks.clear();
            run(() => {
                const current = completedFiles(entries.values());
                return refreshFiles(check.filter(id => current.has(id)));
            });
        },11000);
    }
    async function initialize() {
        await load();
        const native = [...entries.values()].filter(r => r.kind === 'browser' && !terminal(r.state));
        await Promise.all(native.map(refreshNative));
        const hostJobs = await chrome.runtime.sendMessage({mediaTarget:'host',op:'historySnapshot'}).catch(() => null);
        ingest(hostJobs?.value,true);
        const completed = completedFiles(entries.values());
        await refreshFiles(completed);
        checkAfterBrowserScan(completed);
        // Finish removing any placeholders created by older versions that still have a live host.
        const cleared = [...entries.values()].filter(row => row.cleared);
        if (cleared.length) await releaseRecords(cleared);
        await flush();
    }
    let chain = initialize().catch(console.warn);
    function run(fn) {
        const work = chain.then(async () => { const result = await fn(); await flush(); return result; });
        chain = work.catch(console.warn);
        return work;
    }
    async function saveManaged(options) {
        savingUrls.add(options.url);
        try {
            const id = await chrome.downloads.download(options);
            savingIds.add(id);
            if (savingIds.size > 256) savingIds.delete(savingIds.values().next().value);
            return id;
        } finally { savingUrls.delete(options.url); }
    }
    chrome.downloads.onCreated.addListener(item => {
        if (item.byExtensionId !== chrome.runtime.id || savingUrls.has(item.url) || savingIds.has(item.id)) return;
        run(() => { if (nativeRow(item,true)) notify(); });
    });
    chrome.downloads.onChanged.addListener(change => {
        if (!change.state && !change.error && !change.filename && !change.paused && !change.exists && !change.totalBytes) return;
        run(async () => {
            const row = entries.get(nativeId(change.id));
            if (row && await refreshNative(row)) notify();
            if (typeof change.exists?.current === 'boolean') markFileAvailability(change.id,change.exists.current);
        });
    });
    function markFileAvailability(id,exists,isPrivate) {
        for (const row of entries.values()) {
            if (isPrivate != null && row.private !== isPrivate) continue;
            if (row.fileId === id && row.exists !== exists) {
                const next = {...row,exists};
                if (row.kind === 'browser' && !exists && !terminal(row.state)) Object.assign(next,{state:'interrupted',endedAt:Date.now(),canResume:false});
                put(next,true); notify();
            } else if (row.rows?.some(r => r.fileId === id && r.exists !== exists)) {
                put({...row,rows:row.rows.map(r => r.fileId === id ? {...r,exists} : r)},true); notify();
            }
        }
    }
    chrome.downloads.onErased.addListener(id => {run(() => markFileAvailability(id,false));});
    function groupImages(rows) {
        const images = new Map(), list = [];
        for (const row of rows) {
            if (!row.imageBatch) {list.push(row); continue;}
            let group = images.get(row.imageBatch);
            if (!group) {
                group = {id:row.imageBatch,kind:'images',title:row.batchTitle || row.title,startedAt:row.startedAt,
                    sourceUrl:row.sourceUrl,site:row.site,destination:row.destination,rows:[],live:false};
                images.set(group.id,group); list.push(group);
            }
            group.startedAt = Math.min(group.startedAt,row.startedAt);
            group.endedAt = Math.max(group.endedAt || 0,row.endedAt || 0);
            group.rows.push(row);
            if (row.live) group.live = true;
            if (row.canRetry) group.canRetry = true;
            if (!group.destination && row.destination) group.destination = row.destination;
        }
        for (const group of images.values()) {
            group.rows.sort((a,b) => a.imageIndex - b.imageIndex);
            if (group.rows.some(row => !terminal(row.state))) {group.state = 'running'; delete group.endedAt;}
            else if (group.rows.some(row => ['failed','interrupted'].includes(row.state))) group.state = 'failed';
            else if (group.rows.some(row => row.state === 'cancelled')) group.state = 'cancelled';
            else group.state = 'done';
        }
        return list.sort((a,b) => (b.endedAt || b.startedAt) - (a.endedAt || a.startedAt));
    }
    async function list(isPrivate,overview,refreshAll) {
        const visible = () => [...entries.values()].filter(row => !row.cleared && row.private === isPrivate);
        await Promise.all(visible().filter(r => r.kind === 'browser' && !terminal(r.state)).map(refreshNative));
        if (!overview) {
            const ids = completedFiles(visible(),!refreshAll);
            if (refreshAll) checkAfterBrowserScan(ids);
            await refreshFiles(ids);
        }
        const results = groupImages(visible().map(row => ({...row,live:row.kind === 'browser' ? !terminal(row.state) : live.has(row.id),
            canRetry:!!(live.has(row.id) && row.canRetry || row.retryStored)})));
        if (!overview) return results;
        const active = results.filter(row => !terminal(row.state));
        const now = Date.now();
        const latest = results.find(row => row.endedAt <= now && row.state === 'done' && !row.rows?.some(r => r.state !== 'done'));
        if (latest) active.push({...latest,rows:undefined});
        return active;
    }
    async function releaseRecords(records) {
        const targets = records.filter(row => row.kind !== 'browser' && row.kind !== 'manual').map(row =>
            row.kind === 'images' ? {id:row.id,imageIds:row.rows.map(r => r.id)} : {id:row.id});
        let retained = new Set();
        let success = true;
        if (targets.length) {
            const result = await MediaHost.releaseHistory(targets);
            ingest(result.snapshot);
            retained = new Set(result.retained);
            success = !result.failed;
        }
        for (const row of records) {
            if (retained.has(row.id)) continue;
            if (row.kind === 'images') for (const item of row.rows) drop(item.id);
            else drop(row.id);
        }
        return success;
    }
    async function clear(id,isPrivate) {
        const rows = [...entries.values()].filter(r => !r.cleared && r.private === isPrivate);
        const records = groupImages(rows).filter(r => terminal(r.state) && (!id || id === r.id));
        const success = await releaseRecords(records);
        notify(); return success;
    }
    chrome.runtime.onMessage.addListener((msg,sender,reply) => {
        if (sender.id !== chrome.runtime.id) return;
        const url = sender.url?.split(/[?#]/)[0];
        if (url === host && msg.mediaTarget === 'sidebar' && Array.isArray(msg.jobs)) {
            // Keep the event alive until the transition reaches the journal.
            run(() => ingest(msg)).then(() => reply(true),() => reply(false));
            return true;
        }
        if (url !== panel || !['list','clear','associate','record','fileMissing','checkFile'].includes(msg.downloadHistory)) return;
        const isPrivate = !!(privateContext || sender.tab?.incognito);
        run(async () => {
            if (msg.downloadHistory === 'list') return list(isPrivate,msg.overview === true,msg.refreshFiles === true);
            if (msg.downloadHistory === 'clear') return clear(msg.id,isPrivate);
            if (msg.downloadHistory === 'fileMissing' || msg.downloadHistory === 'checkFile') {
                const fileId = msg.fileId;
                if (!Number.isInteger(fileId)) return false;
                const files = [...entries.values()].filter(row => !row.cleared && row.private === isPrivate);
                const file = files.flatMap(row => row.rows || [row]).find(f => f.fileId === fileId && f.state === 'done');
                if (!file || file.exists === false) return false;
                if (msg.downloadHistory === 'fileMissing') {
                    markFileAvailability(fileId,false,isPrivate);
                    return false;
                }
                checkAfterBrowserScan([fileId]);
                return (await refreshFiles([fileId])).get(fileId)?.exists ?? null;
            }
            if (msg.downloadHistory === 'associate') {
                const [item] = await chrome.downloads.search({id:msg.fileId});
                if (item) nativeRow(item,true,{...msg,sourceIncognito:isPrivate || msg.sourceIncognito});
            } else if (['done','handedOff'].includes(msg.state)) {
                const now = Date.now();
                put({id:'manual-'+crypto.randomUUID(),kind:'manual',state:msg.state,title:msg.title,filename:msg.filename,
                    ...source(msg.sourceUrl),destination:msg.destination && fields(msg.destination,['folder','path']),
                    size:msg.size,bytes:msg.size,total:msg.size,startedAt:now,endedAt:now,private:!!(isPrivate || msg.sourceIncognito)},true);
            }
            notify(); return true;
        }).then(reply,() => reply(msg.downloadHistory === 'checkFile' ? null : msg.downloadHistory === 'list' ? [] : false));
        return true;
    });
    return {saveManaged};
})();
