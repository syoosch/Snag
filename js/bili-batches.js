'use strict';

// A separate serial lane shares the normal disk/codec pipeline and never occupies a single-download slot.
globalThis.BiliBatches = (() => {
    const batches = new Map();
    let timer, active, nextAt = 0;
    const cooling = () => 1800 + Math.random()*1200;
    function views() {
        return [...batches.values()].map(b => ({
            id:b.id,batch:true,title:b.title,state:b.state,limit:b.limit,catalog:b.catalog,mode:b.policy.mode,
            sourceUrl:b.sourceUrl,sourceIncognito:b.sourceIncognito,
            destination:{folder:b.target.handle?.name || '',path:b.target.path},
            rows:b.rows.map(row => ({
                key:row.item.key,title:row.item.title,state:row.state,error:row.error,code:row.code,
                quality:row.quality,codec:row.codec,audioCodec:row.audioCodec,size:row.size,fileId:row.fileId,filename:row.filename
            })),current:b.job && view(b.job)
        }));
    }
    function finish(b) {
        if (!b.rows.some(r => r.state === 'queued') && !b.job) { b.state = 'done'; b.limit = null; b.captured = null; }
    }
    function wake() {
        if (active || timer) return;
        const batch = [...batches.values()].find(b => b.state === 'running' && b.rows.some(r => r.state === 'queued'));
        if (!batch) return;
        timer = setTimeout(() => {
            timer = null;
            if (batch.state !== 'running') return wake();
            const row = batch.rows.find(r => r.state === 'queued');
            if (!row) { finish(batch); wake(); return; }
            active = batch;
            run(batch,row).finally(() => {
                active = null;
                nextAt = Date.now()+BiliBatches.cooldown();
                finish(batch); notify(true); wake();
            });
        },Math.max(0,nextAt-Date.now()));
    }
    async function run(b,row) {
        const {item} = row;
        const job = {id:'job-'+crypto.randomUUID(),title:item.title,mode:b.policy.mode,state:'downloading',ready:[],counts:[],batch:true};
        const controller = new AbortController(), signal = controller.signal;
        b.job = job; b.controller = controller; row.state = 'active'; notify(true);
        try {
            await bridge('dirty');
            const cached = b.captured?.cid && String(item.cid) === String(b.captured.cid) ? b.captured : null;
            const match = await BiliAPI.resolve(item,b.policy,signal,cached);
            Object.assign(row,{quality:match.quality,codec:match.codec,audioCodec:match.audioCodec});
            const prefix = b.policy.prefix ? String(row.index).padStart(b.digits,'0')+' - ' : '';
            job.request = {files:match.files,mode:b.policy.mode,title:prefix+item.title,destination:b.target,saveAs:false};
            let result;
            try { result = await prepareOutput(job,signal,false); }
            catch (error) {
                if (!match.cached || ![401,403,404,410].includes(error.sourceFailure?.status)) throw error;
                await discard(job); job.plan = null; job.sizes = [];
                const fresh = await BiliAPI.resolve(item,b.policy,signal);
                job.request.files = fresh.files;
                Object.assign(row,{quality:fresh.quality,codec:fresh.codec,audioCodec:fresh.audioCodec});
                result = await prepareOutput(job,signal,false);
            }
            const file = result.output instanceof Blob ? result.output : await result.output.getFile();
            await save(job,file,outputName(job.request.title,result.ext),signal);
            Object.assign(row,{state:'done',size:file.size,fileId:job.fileId,filename:job.filename,codec:row.codec || result.codec});
        } catch (error) {
            const code = error.code || error.sourceFailure?.status;
            if (signal.aborted) row.state = b.cancelled ? 'removed' : 'queued';
            else if (error.kind === 'limited' || [412,429].includes(code)) {
                row.state = 'queued';
                for (const batch of batches.values()) if (batch.state === 'running') {
                    batch.state = 'paused'; batch.limit = code;
                }
            } else {
                const skipped = error.kind === 'skipped' || [401,403,404,410].includes(code);
                row.state = skipped ? 'skipped' : 'failed';
                row.error = (error.kind || /^media[A-Z]/.test(error.message)) ? error.message : 'batchApiFailed';
                row.code = code;
            }
        } finally {
            await discard(job);
            b.job = b.controller = null;
        }
    }
    async function start(req) {
        if (!Array.isArray(req?.items) || !req.items.length || !['full','video','audio'].includes(req.policy?.mode)) throw new Error('mediaBadFile');
        const target = await SnagFolders.resolve(req.destination) || {};
        target.path = SnagFolders.batchPath(target.path,req.title,req.policy.subfolder);
        const unique = new Map();
        for (const item of req.items) if (!item.invalid && item.key && (item.epId || item.bvid || item.aid) && !unique.has(item.key)) {
            const index = Number.isSafeInteger(item.index) && item.index > 0 ? item.index : unique.size+1;
            unique.set(item.key,{item,index,state:'queued'});
        }
        if (!unique.size) throw new Error('mediaBadFile');
        const rows = [...unique.values()], id = 'batch-'+crypto.randomUUID();
        const digits = rows.reduce((n,r) => Math.max(n,String(r.index).length),3);
        batches.set(id,{id,title:req.title,catalog:req.catalog,rows,digits,target,policy:req.policy,captured:req.captured,
            sourceUrl:req.sourceUrl,sourceIncognito:req.sourceIncognito,state:'running'});
        notify(true); wake();
        return id;
    }
    function clearFinished(id) {
        const b = batches.get(id);
        if (b && (b.state !== 'done' || b.job)) return false;
        batches.delete(id);
        return true;
    }
    function control({id,action,key}) {
        const b = batches.get(id);
        if (!b) return;
        const row = key && b.rows.find(r => r.item.key === key);
        if (action === 'pause' && b.state === 'running') {
            b.state = 'paused';
            if (b.job?.state !== 'saving') b.controller?.abort();
        } else if (action === 'resume') {
            b.limit = null; b.cancelled = false; b.state = 'running';
        } else if (action === 'retry') {
            for (const r of b.rows) if ((!key && r.state === 'failed') || (r === row && ['failed','skipped'].includes(r.state))) {
                r.state = 'queued'; r.error = r.code = undefined;
            }
            b.cancelled = false;
            if (b.state !== 'paused') b.state = 'running';
        } else if (action === 'remove' && row?.state === 'queued') row.state = 'removed';
        else if (action === 'cancel') {
            b.cancelled = true; b.limit = null; b.state = 'running';
            for (const r of b.rows) if (r.state === 'queued') r.state = 'removed';
            if (b.job?.state !== 'saving') b.controller?.abort();
        } else if (action === 'clear') clearFinished(id);
        finish(b); notify(true); wake();
    }
    return {start,control,views,clearFinished,cooldown:cooling};
})();
