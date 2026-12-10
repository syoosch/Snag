'use strict';

// Only failed, reproducible image requests survive the short-lived media cache.
// Keep directory handles in IndexedDB; don't persist cookies, signed URLs or inline image bytes.
globalThis.ImageBatchRetries = (() => {
    let database;
    function open() {
        if (!database) database = new Promise((resolve,reject) => {
            const request = indexedDB.open('snag-image-retries',1);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore('images',{keyPath:'id'});
                store.createIndex('batch','batch');
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        }).catch(error => { database = null; throw error; });
        return database;
    }
    async function transaction(mode,operation) {
        const db = await open();
        return new Promise((resolve,reject) => {
            const tx = db.transaction('images',mode);
            const request = operation(tx.objectStore('images'));
            tx.oncomplete = () => resolve(request?.result);
            tx.onabort = tx.onerror = () => reject(tx.error);
        });
    }
    function publicUrl(address) {
        try {
            const url = new URL(address);
            if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
            for (const [key,value] of url.searchParams) {
                if (!/^(?:format|name|width|height|w|h|quality|q|page)$/i.test(key) || !/^[\w-]{1,16}$/.test(value)) return;
            }
            url.hash = '';
            return url.href;
        } catch { return; }
    }
    function safeFile(file) {
        const url = publicUrl(file.url);
        if (!url || file.inline || Object.keys(file.headers || {}).some(k=>/^(?:authorization|cookie)$/i.test(k))) return;
        const referer = publicUrl(file.headers?.referer);
        return {url,kind:'image',headers:referer ? {referer} : {},size:file.size,ext:file.ext,upgrade:file.upgrade,serverName:file.serverName};
    }
    async function remember(job) {
        const req = job.request;
        if (!req?.imageBatch || req.sourceIncognito) return false;
        const image = req.files[0];
        const versions = (image.imageVersions || [image]).map(safeFile).filter(Boolean);
        if (!versions.length) return false;
        const {tabId,windowId,title,imageBatch,batchTitle,destination} = req;
        const sourceUrl = publicUrl(req.sourceUrl);
        // A resource key can itself contain an expiring URL. The stable job ID identifies a restored row.
        const request = {tabId,windowId,title,imageBatch,batchTitle,destination,sourceUrl,key:job.id,mode:'full',
            saveAs:false,files:[{...versions[0],url:publicUrl(image.url) || versions[0].url,ext:image.ext,
                imageNaming:image.imageNaming,templateDirectory:image.templateDirectory,imageVersions:versions}]};
        await transaction('readwrite',store=>store.put({id:job.id,batch:imageBatch,request}));
        return true;
    }
    const rows = batch => transaction('readonly',store=>store.index('batch').getAll(batch));
    const remove = id => transaction('readwrite',store=>store.delete(id));
    function forget(batch) {
        return transaction('readwrite',store=>{
            const cursor = store.index('batch').openKeyCursor(batch);
            cursor.onsuccess = () => {
                if (cursor.result) { store.delete(cursor.result.primaryKey); cursor.result.continue(); }
            };
        });
    }
    return {remember,rows,remove,forget};
})();
