'use strict';

// Directory handles are structured-cloneable in IndexedDB, but not in Chromium runtime messages.
globalThis.SnagFolders = (() => {
    let opening;
    function database() {
        if (!opening) opening = new Promise((resolve,reject) => {
            const request = indexedDB.open('snag-folders-v1',1);
            request.onupgradeneeded = () => request.result.createObjectStore('entries');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        }).catch(error => { opening = null; throw error; });
        return opening;
    }
    async function record(method,key,value) {
        const db = await database();
        return new Promise((resolve,reject) => {
            const tx = db.transaction('entries',method.startsWith('get') ? 'readonly' : 'readwrite',{durability:'strict'});
            const store = tx.objectStore('entries');
            const op = method === 'put' ? store.put(value,key) : store[method](key);
            tx.oncomplete = () => resolve(op.result);
            tx.onabort = () => reject(tx.error || op.error);
        });
    }
    function component(value) {
        let name = String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,'_')
            .trim().slice(0,150).replace(/[ .]+$/g,'').replace(/^\.+/,'');
        if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
        return name;
    }
    function relative(path) {
        return String(path || '').split(/[\\/]/).map(component).filter(Boolean).join('/');
    }
    async function settings() {
        return await record('get','default') || {mode:'browser',relative:''};
    }
    function displayPath(root,path = '') {
        return [root,...path.split('/')].filter(Boolean).join(' / ');
    }
    function batchPath(path,title,subfolder) {
        return [relative(path),subfolder && (component(title) || 'Bilibili')].filter(Boolean).join('/');
    }
    async function configure(config) {
        await record('put','default',{...config,relative:relative(config.relative)});
        const channel = new BroadcastChannel('snag-folder-settings');
        channel.postMessage(true); channel.close();
    }
    async function pick() {
        try { return await window.showDirectoryPicker({id:'snag-downloads',mode:'readwrite'}); }
        catch (error) {
            if (error.name === 'AbortError' && !/sensitive|restricted|system directory/i.test(error.message)) return null;
            throw new Error('folderPickError');
        }
    }
    async function permission(handle,ask = false) {
        try {
            if (!handle) return false;
            const rw = {mode:'readwrite'};
            if (ask && navigator.userActivation?.isActive && handle.requestPermission)
                return await handle.requestPermission(rw) === 'granted';
            return await handle.queryPermission(rw) === 'granted' || ask && await handle.requestPermission(rw) === 'granted';
        } catch { return false; }
    }
    async function issueTicket(handle) {
        const range = IDBKeyRange.bound('ticket-','ticket-\uffff');
        for (const ticket of await record('getAll',range)) {
            if (ticket.expires < Date.now()) await record('delete',ticket.key);
        }
        const key = 'ticket-' + crypto.randomUUID();
        await record('put',key,{key,handle,expires:Date.now()+86400000});
        return key;
    }
    async function share(handle,run) {
        const key = await issueTicket(handle);
        try { return await run(key); }
        finally { await record('delete',key); }
    }
    async function resolve(target) {
        if (!target?.ticket) return target;
        const {handle} = await record('get',target.ticket) || {};
        if (!handle) throw new Error('mediaFolderAccess');
        return {handle,path:relative(target.path)};
    }
    async function takeTicket(ticket) {
        try { return (await resolve({ticket})).handle; }
        finally { await record('delete',ticket); }
    }
    function filename(path,name) {
        return [relative(path),component(name) || 'media'].filter(Boolean).join('/');
    }
    async function releaseReservation(pending) {
        try {
            const entry = await pending.directory.getFileHandle(pending.name);
            const file = await entry.getFile();
            if (!file.size && file.lastModified === pending.modified && await entry.isSameEntry(pending.entry)) {
                if (pending.swap) {
                    const swap = await pending.directory.getFileHandle(pending.swap.name).catch(()=>null);
                    if (swap && await swap.isSameEntry(pending.swap)) await pending.directory.removeEntry(swap.name);
                }
                await pending.directory.removeEntry(pending.name);
            }
        } catch (error) { if (error.name !== 'NotFoundError') throw error; }
        await record('delete',pending.key);
    }
    async function recover(handle) {
        for (const pending of await record('getAll',IDBKeyRange.bound('pending-','pending-\uffff'))) {
            const allowed = handle ? await handle.isSameEntry(pending.root).catch(()=>false) : await permission(pending.root);
            if (allowed) await releaseReservation(pending).catch(()=>{});
        }
    }
    function recoverGranted() {
        return navigator.locks.request('snag-local-filename',()=>recover());
    }
    async function write(handle,path,name,file,signal) {
        // Serialise the check and allocation across all Snag windows, including concurrent singles.
        return navigator.locks.request('snag-local-filename',{signal},async () => {
            // A killed browser can leave an empty reservation before the transactional close.
            await recover(handle);
            let directory = handle;
            for (const part of relative(path).split('/').filter(Boolean))
                directory = await directory.getDirectoryHandle(part,{create:true});
            const clean = component(name) || 'media', dot = clean.lastIndexOf('.');
            const stem = dot > 0 ? clean.slice(0,dot) : clean, ext = dot > 0 ? clean.slice(dot) : '';
            for (let index = 0; ; index++) {
                signal.throwIfAborted();
                const next = index ? stem + ' (' + index + ')' + ext : clean;
                try { await directory.getFileHandle(next); continue; }
                catch (error) {
                    if (error.name === 'TypeMismatchError') continue;
                    if (error.name !== 'NotFoundError') throw error;
                }
                const entry = await directory.getFileHandle(next,{create:true});
                const initial = await entry.getFile();
                if (initial.size) continue;
                const pending = {key:'pending-'+crypto.randomUUID(),root:handle,directory,entry,name:next,modified:initial.lastModified};
                let writer;
                try {
                    await record('put',pending.key,pending);
                    // Some Chromium filesystems expose the writer's swap file. Journal only a new
                    // handle observed during allocation, never an existing file with the same suffix.
                    const swapName = next+'.crswap';
                    const free = await directory.getFileHandle(swapName).then(()=>false,e=>e.name === 'NotFoundError');
                    writer = await entry.createWritable({mode:'exclusive'});
                    if (free) {
                        pending.swap = await directory.getFileHandle(swapName).catch(()=>null);
                        if (pending.swap) await record('put',pending.key,pending);
                    }
                    // pipeTo aborts the transactional writable on a read error or cancellation.
                    await file.stream().pipeTo(writer,{signal});
                } catch (error) {
                    await writer?.abort().catch(()=>{});
                    await releaseReservation(pending).catch(() => {});
                    throw error;
                }
                await record('delete',pending.key).catch(() => {});
                return next;
            }
        });
    }
    return {component,relative,displayPath,batchPath,settings,configure,pick,permission,share,resolve,issueTicket,takeTicket,filename,write,recoverGranted};
})();
