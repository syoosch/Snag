'use strict';

(() => {
    const toggle = $id('downloads-toggle'), panel = $id('downloads-panel');
    const message = $id('downloads-message'), activeSection = $id('downloads-active'), history = $id('downloads-history');
    const busyStates = new Set(['queued','active','downloading','processing','saving','running','paused']);
    const stateKeys = {
        active:'sideDownloading',running:'batchRunning',paused:'batchPaused',failed:'batchFailed',skipped:'batchSkipped',
        cancelled:'downloadPanelCancelled',removed:'batchRemoved',interrupted:'mediaSourceFailed',handedOff:'downloadPanelHandedOff'
    };
    const entries = new Map();
    let jobs = [], fullList = false, loadingError = false, fetching = false, dirty = false, pollTimer;
    const completionDuration = 4000;
    let dismissedThrough = Date.now(), completionTimer;
    const busy = job => busyStates.has(job.state);
    const text = (node,value) => { if (node.textContent !== value) node.textContent = value; };

    // Keep open details, scroll position and focused actions during progress updates.
    function arrange(parent,nodes) {
        const keep = new Set(nodes);
        for (const child of Array.from(parent.children)) if (!keep.has(child)) child.remove();
        for (const [index,node] of nodes.entries()) {
            if (parent.children[index] !== node) parent.insertBefore(node,parent.children[index] || null);
        }
    }
    function transferred(job) {
        if (job.state === 'paused') return [i18n.batchPaused,bytes(job.bytes)].filter(Boolean).join(' · ');
        if (job.state === 'downloading' && job.totalParts)
            return [progressLabel(job),bytes(job.bytes)].filter(Boolean).join(' · ');
        if (job.state === 'downloading' && !job.totalParts && job.segmentProgress == null) {
            const received = bytes(job.bytes);
            if (!(job.total > 0)) return [i18n.sideDownloading,received].filter(Boolean).join(' · ');
            return [progressLabel(job),received+' / '+bytes(job.total)].join(' · ');
        }
        return stateKeys[job.state] ? i18n[stateKeys[job.state]] : progressLabel(job);
    }
    function rowStatus(job) {
        if (job.state === 'failed') return job.sourceFailure ? progressLabel(job) : i18n[job.error || 'batchFailed'] || i18n.batchFailed;
        if (job.state === 'skipped' && job.error) return [i18n.batchSkipped,i18n[job.error] || job.error].join(' · ');
        if (job.state === 'done') return [i18n.downloaded,bytes(job.result?.size ?? job.size)].filter(Boolean).join(' · ');
        return transferred(job);
    }
    function groupSummary(job) {
        const count = (...states) => job.rows.filter(row => states.includes(row.state)).length;
        const failed = count('failed','interrupted'), cancelled = count('removed','cancelled');
        const key = job.kind === 'images' ? 'downloadPanelImageCount' : 'downloadPanelEpisodeCount';
        const parts = [i18n(key,[String(count('done')),String(job.rows.length)])];
        if (failed) parts.push(i18n('downloadPanelFailedCount',String(failed)));
        if (cancelled) parts.push(i18n('downloadPanelRemovedCount',String(cancelled)));
        if (count('skipped')) parts.push(i18n.batchSkipped+' '+count('skipped'));
        if (job.state === 'paused') parts.push(i18n.batchPaused);
        return parts.join(' · ');
    }
    function measure(job) {
        if (job.rows?.length) return {unit:'items',value:job.rows.filter(row => !busy(row)).length,total:job.rows.length};
        if (job.state !== 'downloading' && job.state !== 'paused') return;
        if (job.totalParts > 0) return {unit:'parts',value:job.completedParts || 0,total:job.totalParts};
        if (job.segmentProgress != null) return {unit:'percent',value:job.segmentProgress,total:100};
        if (job.total > 0) return {unit:'bytes',value:job.bytes || 0,total:job.total};
    }
    function overall(active) {
        const amounts = active.map(measure);
        if (!amounts.length || !amounts.every(a => a && a.unit === amounts[0].unit)) return null;
        if (amounts[0].unit === 'percent' && amounts.length > 1) return null;
        return Math.min(100,100 * amounts.reduce((n,a)=>n+a.value,0) / amounts.reduce((n,a)=>n+a.total,0));
    }
    function savedAt(job,now) {
        if (!job.endedAt || job.endedAt > now || job.state !== 'done' || job.rows?.some(row => row.state !== 'done')) return 0;
        return job.endedAt;
    }
    function toolbar(active) {
        clearTimeout(completionTimer);
        const now = Date.now();
        const latest = jobs.reduce((n,job)=>Math.max(n,savedAt(job,now)),0);
        if (active.length || !panel.hidden || document.hidden) dismissedThrough = Math.max(dismissedThrough,latest);
        const remaining = latest + completionDuration - now;
        const state = active.length ? 'active' : latest > dismissedThrough && remaining > 0 ? 'done' : 'idle';
        if (state === 'done') completionTimer = setTimeout(() => toolbar(jobs.filter(busy)),remaining);
        const amount = overall(active);
        toggle.dataset.state = state;
        toggle.dataset.indeterminate = String(state === 'active' && amount == null && active.some(job=>job.state !== 'paused'));
        toggle.querySelector('.indicator-progress').setAttribute('stroke-dasharray',(amount ?? 24)+' 100');
        const label = state === 'active' ? i18n('downloadPanelActiveCount',String(active.length)) :
            state === 'done' ? i18n.downloadPanelSaved : i18n.downloadPanelTitle;
        toggle.title = label;
        toggle.setAttribute('aria-label',label);
    }
    function action(id,label,run) { return {id,label,run}; }
    function actionsFor(job,row) {
        const target = row || job;
        const fileId = target.fileId;
        const buttons = [];
        const command = (operation,params) => mediaCommand(operation,{id:job.id,...params});
        const batch = (operation,key) => command('batchControl',{action:operation,key});
        if (target.state === 'done' && fileId != null && target.exists !== false)
            buttons.push(action('show-file',i18n.sideShowFile,()=>chrome.downloads.show(fileId)));
        if (job.kind === 'images') {
            const failed = (row ? [row] : job.rows || []).filter(r => ['failed','interrupted'].includes(r.state) && r.canRetry);
            if (failed.length) buttons.push(action(row ? 'retry' : 'retry-failed',row ? i18n.retryDownload : i18n.batchRetryFailed,
                ()=>retryImageBatch(job.id,failed.map(r=>r.id))));
            if (row?.live && busy(row))
                buttons.push(action('cancel',i18n.mediaCancel,()=>mediaCommand('cancel',{id:row.id})));
        } else if (job.kind === 'bili' && job.live) {
            if (row) {
                if (['failed','skipped'].includes(row.state))
                    buttons.push(action('retry',i18n.retryDownload,()=>batch('retry',row.key)));
                if (row.state === 'queued') buttons.push(action('remove',i18n.batchRemove,()=>batch('remove',row.key)));
            } else {
                if (busy(job)) {
                    const paused = job.state === 'paused';
                    buttons.push(action(paused ? 'resume' : 'pause',paused ? i18n.batchResume : i18n.batchPause,()=>batch(paused ? 'resume' : 'pause')));
                    buttons.push(action('cancel',i18n.batchCancelRemaining,()=>batch('cancel')));
                }
                if (job.rows?.some(r=>r.state === 'failed')) buttons.push(action('retry-failed',i18n.batchRetryFailed,()=>batch('retry')));
            }
        } else if (job.kind === 'browser' && fileId != null) {
            if (job.state === 'downloading') buttons.push(action('pause',i18n.batchPause,()=>chrome.downloads.pause(fileId)));
            if (job.canResume) buttons.push(action('resume',i18n.batchResume,()=>chrome.downloads.resume(fileId)));
            if (busy(job)) buttons.push(action('cancel',i18n.mediaCancel,()=>chrome.downloads.cancel(fileId)));
        } else if (job.kind === 'media' && job.live) {
            if (job.canRetry) buttons.push(action('retry',i18n.retryDownload,()=>job.error === 'mediaFolderAccess' ? retryFolderJob(job.id) : command('retry')));
            if (busy(job)) buttons.push(action('cancel',i18n.mediaCancel,()=>command('cancel')));
        }
        if (!row && /^https?:\/\//i.test(job.sourceUrl || ''))
            buttons.push(action('open-source',i18n.downloadPanelSource,()=>chrome.tabs.create({url:job.sourceUrl})));
        if (!row && !busy(job)) buttons.push(action('clear',i18n.batchClearRecord,()=>clearHistory(job.id)));
        return buttons;
    }
    function renderActions(box,actions) {
        const buttons = new Map(Array.from(box.children,btn=>[btn.dataset.action,btn]));
        const nodes = actions.map(({id,label,run})=>{
            const btn = buttons.get(id) || el('button',null,'text-btn');
            btn.type = 'button';
            btn.dataset.action = id;
            text(btn,label);
            btn.onclick = async () => {
                btn.disabled = true;
                text(message,'');
                try {await run();await refresh();}
                catch (error) {text(message,i18n[error.message] || error.message || i18n.downloadPanelUnavailable);}
                finally {btn.disabled = false;}
            };
            return btn;
        });
        arrange(box,nodes);
    }
    function displayName(job) {
        return (job.filename?.split(/[\\/]/).pop() || job.title || i18n.downloadPanelTitle);
    }
    function location(job) {
        if (job.filename && /[\\/]/.test(job.filename)) return job.filename;
        if (!job.destination) return job.filename || '';
        const dest = job.destination;
        return SnagFolders.displayPath(dest.folder || i18n.folderBrowser,[dest.path,job.filename].filter(Boolean).join('/'));
    }
    function renderDetails(entry) {
        const job = entry.job;
        if (!entry.open || !job) return;
        const fields = [location(job),job.limit && i18n('batchLimited',String(job.limit)),
            job.current && [job.current.title,transferred(job.current)].join(' · ')].filter(Boolean);
        const info = entry.querySelector('.download-location');
        text(info,fields.join(' · ')); info.hidden = !fields.length;
        renderActions(entry.querySelector('.download-actions'),actionsFor(job));
        const list = entry.querySelector('.download-children');
        const old = new Map(Array.from(list.children,child=>[child.dataset.id,child]));
        const filter = entry.querySelector('select')?.value;
        const rows = job.rows || [];
        const children = (filter && filter !== 'all' ? rows.filter(row=>row.state === filter) : rows).map(row=>{
            const key = String(row.id ?? row.key);
            const child = old.get(key) || el('div',null,'download-child');
            if (!child.childElementCount) child.append(el('strong'),el('small'),el('div',null,'download-actions'));
            child.dataset.id = key; child.dataset.state = row.state;
            text(child.children[0],displayName(row));
            const detail = [rowStatus(row),row.quality && BiliWorkbench.qualityLabel(row.quality),row.codec,
                row.audioCodec !== row.codec && row.audioCodec,row.code,location(row)].filter(Boolean);
            text(child.children[1],detail.join(' · '));
            renderActions(child.children[2],actionsFor(job,row));
            return child;
        });
        arrange(list,children);
    }
    function item(job) {
        let entry = entries.get(job.id);
        const imageBatch = job.kind === 'images';
        if (!entry) {
            entry = el('details',null,imageBatch ? '' : 'download-entry');
            const summary = el('summary');
            summary.append(el('strong'),el('small'),el('progress'));
            const detail = el('div',null,'download-detail');
            detail.append(el('small',null,'download-location'),el('div',null,'download-actions'));
            if (job.kind === 'bili') {
                const filter = el('select');
                filter.setAttribute('aria-label',i18n.filter);
                for (const [state,label] of Object.entries({all:'sideAll',active:'sideDownloading',failed:'batchFailed',skipped:'batchSkipped',done:'downloaded'}))
                    filter.add(new Option(i18n[label],state));
                filter.onchange = () => renderDetails(entry);
                detail.append(filter);
            }
            detail.append(el('div',null,'download-children'));
            entry.append(summary,detail);
            entry.ontoggle = () => renderDetails(entry);
            if (imageBatch) {
                const card = el('div',null,'download-entry image-batch-entry');
                card.append(entry,el('div',null,'download-actions'));
            }
            entries.set(job.id,entry);
        }
        const card = imageBatch ? entry.parentElement : entry;
        entry.job = job; card.dataset.id = job.id; card.dataset.kind = job.kind; card.dataset.state = job.state;
        const summary = entry.firstElementChild;
        text(summary.children[0],displayName(job));
        text(summary.children[1],[job.site,job.rows ? groupSummary(job) : rowStatus(job)].filter(Boolean).join(' · '));
        const bar = summary.children[2], amount = busy(job) && measure(job);
        bar.hidden = !amount;
        if (amount) {
            bar.max = amount.total;
            bar.value = amount.value;
            bar.setAttribute('aria-label',displayName(job));
        }
        renderDetails(entry);
        if (imageBatch) renderActions(card.lastElementChild,busy(job) ? [
            action('cancel-batch',i18n.downloadPanelCancelBatch,()=>mediaCommand('imageBatchCancel',{id:job.id}))
        ] : []);
        return card;
    }
    const locale = chrome.i18n.getUILanguage();
    const dateFormat = new Intl.DateTimeFormat(locale,{year:'numeric',month:'short',day:'numeric'});
    const relative = new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
    function render() {
        const active = jobs.filter(busy);
        toolbar(active);
        if (panel.hidden || !fullList) return;
        const focused = document.activeElement.closest('.download-entry');
        $id('downloads-empty').hidden = loadingError || !!jobs.length;
        activeSection.hidden = !active.length;
        history.hidden = active.length === jobs.length;
        arrange(activeSection.querySelector('.download-entries'),active.map(item));
        const days = new Map();
        const past = jobs.filter(job=>!busy(job)).sort((a,b)=>(b.endedAt || b.startedAt)-(a.endedAt || a.startedAt));
        const midnight = new Date().setHours(0,0,0,0);
        const yesterday = new Date(midnight); yesterday.setDate(yesterday.getDate()-1);
        for (const job of past) {
            const date = new Date(job.endedAt || job.startedAt || midnight).setHours(0,0,0,0);
            if (!days.has(date)) days.set(date,[]);
            days.get(date).push(item(job));
        }
        const container = history.querySelector('.download-days');
        const existing = new Map(Array.from(container.children,node=>[+node.dataset.day,node]));
        const sections = [];
        for (const [date,rows] of days) {
            const group = existing.get(date) || el('section');
            if (!group.childElementCount) group.append(el('h4'),el('div',null,'download-entries'));
            group.dataset.day = date;
            text(group.firstElementChild,date === midnight ? relative.format(0,'day') :
                date === yesterday.getTime() ? relative.format(-1,'day') : dateFormat.format(date));
            arrange(group.lastElementChild,rows); sections.push(group);
        }
        arrange(container,sections);
        const ids = new Set(jobs.map(job=>job.id));
        for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id);
        if (focused && document.activeElement === document.body) {
            const target = entries.get(focused.dataset.id)?.firstElementChild || $id('downloads-close');
            target.focus({preventScroll:true});
        }
    }
    async function refresh() {
        if (fetching) {dirty = true;return;}
        clearTimeout(pollTimer);
        fetching = true;
        try {
            const overview = panel.hidden;
            const result = await chrome.runtime.sendMessage({downloadHistory:'list',overview});
            if (!Array.isArray(result)) throw new Error();
            jobs = result;
            if ((!fullList && !overview) || loadingError) text(message,'');
            fullList = !overview;
            loadingError = false;
        } catch {
            loadingError = true;
            if (!panel.hidden) text(message,i18n.downloadPanelUnavailable);
        } finally {
            fetching = false;
            render();
            if (dirty) {dirty = false;pollTimer = setTimeout(refresh,100);}
            else if (jobs.some(job=>job.kind === 'browser' && job.state === 'downloading'))
                pollTimer = setTimeout(refresh,1000);
        }
    }
    async function clearHistory(id) {
        const result = await chrome.runtime.sendMessage({downloadHistory:'clear',...(id != null && {id})});
        if (result !== true) throw new Error(i18n.downloadPanelUnavailable);
    }
    function closePanel(focus) {
        if (panel.hidden) return;
        dismissedThrough = Date.now();
        panel.hidden = true;
        toggle.setAttribute('aria-expanded','false');
        if (focus) toggle.focus({preventScroll:true});
    }
    toggle.onclick = () => {
        if (!panel.hidden) return closePanel(true);
        $id('more').open = false;
        panel.hidden = false;
        toggle.setAttribute('aria-expanded','true');
        text(message,fullList ? '' : i18n.loading);
        render();
        refresh();
    };
    $id('downloads-close').onclick = () => closePanel(true);
    $id('downloads-clear').onclick = async () => {
        if (!confirm(i18n.downloadPanelConfirmClear)) return;
        try {await clearHistory();await refresh();$id('downloads-close').focus();}
        catch {text(message,i18n.downloadPanelUnavailable);}
    };
    document.addEventListener('pointerdown',e=>{
        if (e.target.closest('dialog[open]')) return;
        if (!panel.contains(e.target) && !toggle.contains(e.target)) closePanel(false);
    });
    document.addEventListener('keydown',e=>{
        if (e.key === 'Escape' && !panel.hidden && !document.querySelector('dialog[open]')) {e.preventDefault();closePanel(true);}
    });
    document.addEventListener('focusin',e=>{
        if (e.target.closest('dialog[open]')) return;
        if (e.target !== toggle && !panel.contains(e.target)) closePanel(false);
    });
    chrome.runtime.onMessage.addListener(m=>{if (m.downloadHistory === 'updated') refresh();});
    document.addEventListener('visibilitychange',()=>{
        dismissedThrough = Date.now();
        toolbar(jobs.filter(busy));
        if (!document.hidden) refresh();
    });
    refresh();
})();
