'use strict';

(() => {
    const toggle = $id('downloads-toggle'), panel = $id('downloads-panel');
    const message = $id('downloads-message'), activeSection = $id('downloads-active'), history = $id('downloads-history');
    const scroll = $id('downloads-scroll'), more = $id('downloads-more'), tail = $id('downloads-tail');
    const busyStates = new Set(['queued','active','downloading','processing','saving','running','paused']);
    const stateKeys = {
        active:'sideDownloading',running:'batchRunning',paused:'batchPaused',failed:'batchFailed',skipped:'batchSkipped',
        cancelled:'downloadPanelCancelled',removed:'batchRemoved',interrupted:'mediaSourceFailed',handedOff:'downloadPanelHandedOff'
    };
    const entries = new Map();
    const initialHistoryCount = 1;
    const pageSize = 8;
    let visibleHistory = initialHistoryCount, checkFiles = false;
    const historyObserver = new IntersectionObserver(changes => {
        if (changes.at(-1).isIntersecting && !panel.hidden && !tail.hidden) appendHistoryPage();
    },{root:scroll,rootMargin:'0px 0px 100px 0px'});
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
        if ((job.clip || job.danmakuProgress) && activeJob(job)) return progressLabel(job);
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
        if (missing(job)) return i18n.downloadPanelMissing;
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
    function missing(target) {
        return target.state === 'done' && Number.isInteger(target.fileId) && target.exists === false;
    }
    function confirmDeletion(target,remove) {
        const dialog = $id('download-delete-confirm');
        if (dialog.open) return;
        text($id('download-delete-name'),displayName(target));
        dialog.returnValue = 'cancel';
        dialog.querySelector('form').onsubmit = event => {
            if (dialog.open && event.submitter?.value === 'delete') remove();
        };
        dialog.showModal();
    }
    function action(id,label,run,confirm) { return {id,label,run,confirm}; }
    function actionsFor(job,row) {
        const target = row || job;
        const fileId = target.fileId;
        const buttons = [];
        const command = (operation,params) => mediaCommand(operation,{id:job.id,...params});
        const batch = (operation,key) => command('batchControl',{action:operation,key});
        if (target.state === 'done' && Number.isInteger(fileId) && target.exists === true) {
            buttons.push(action('open-file',i18n.downloadPanelOpen,()=>SnagDownloadFiles.perform('open',target)),
                action('show-file',i18n.sideShowFile,()=>SnagDownloadFiles.perform('show',target)),
                action('delete-file',i18n.downloadPanelDelete,()=>SnagDownloadFiles.perform('delete',target),
                    remove=>confirmDeletion(target,remove)));
        }
        if (job.kind === 'images') {
            if (!row && busy(job))
                buttons.push(action('cancel-batch',i18n.downloadPanelCancelBatch,()=>mediaCommand('imageBatchCancel',{id:job.id})));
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
        const source = target.sourceUrl || job.sourceUrl;
        if (/^https?:\/\//i.test(source))
            buttons.push(action('open-source',i18n.downloadPanelSource,()=>chrome.tabs.create({url:source})));
        if (!row && !busy(job)) buttons.push(action('clear',i18n.downloadPanelRemoveRecord,()=>clearHistory(job.id)));
        return buttons;
    }
    function symbol(id) {
        const svg = $id('job-shortcut').content.querySelector('svg').cloneNode(true);
        svg.querySelector('use').setAttribute('href','img/interface.svg#'+id);
        return svg;
    }
    const actionIcons = {'show-file':'folder','delete-file':'trash'};
    function renderActions(box,actions) {
        const buttons = new Map(Array.from(box.children,btn=>[btn.dataset.action,btn]));
        const nodes = actions.map(({id,label,run,confirm})=>{
            let btn = buttons.get(id);
            if (!btn) {
                const icon = actionIcons[id];
                btn = el('button',null,icon ? 'icon-btn' : 'text-btn');
                btn.type = 'button';
                btn.dataset.action = id;
                if (icon) {
                    btn.append(symbol(icon));
                    btn.title = label;
                    btn.setAttribute('aria-label',label);
                } else text(btn,label);
            }
            const execute = async () => {
                btn.setAttribute('aria-busy','true');
                text(message,'');
                // Cancelling a folder prompt leaves the failed job unchanged.
                // Release the retry button without waiting for a history round trip.
                try {if (await run() !== false) await refresh();}
                catch (error) {
                    text(message,i18n[error.message] || error.message || i18n.downloadPanelUnavailable);
                    await refresh();
                } finally {btn.removeAttribute('aria-busy');}
            };
            btn.onclick = () => {
                if (btn.getAttribute('aria-busy') === 'true') return;
                if (confirm) confirm(execute);
                else execute();
            };
            return btn;
        });
        arrange(box,nodes);
    }
    function displayName(job) {
        return (job.filename?.split(/[\\/]/).pop() || job.title || i18n.downloadPanelTitle);
    }
    function location(job,dest = job.destination) {
        if (job.filename && /[\\/]/.test(job.filename)) return job.filename;
        if (!dest) return job.filename || '';
        return SnagFolders.displayPath(dest.folder || i18n.folderBrowser,[dest.path,job.filename].filter(Boolean).join('/'));
    }
    // The browser may use a temporary filename or a generic icon until the download completes.
    function fileIcon(box,target) {
        const fileId = !missing(target) && Number.isInteger(target.fileId) ? target.fileId : null;
        const key = fileId == null ? '' : JSON.stringify([fileId,target.filename,target.state === 'done']);
        if (box.iconKey === key) return;
        box.iconKey = key;
        box.replaceChildren(symbol('file'));
        if (fileId == null) return;
        chrome.downloads.getFileIcon(fileId,{size:32}).then(url => {
            if (box.iconKey !== key || !url) return;
            const image = el('img');
            image.alt = '';
            image.src = url;
            box.replaceChildren(image);
        }).catch(() => {});
    }
    function showOptions(card,open) {
        card.querySelector('.download-options').hidden = !open;
        card.querySelector('[data-action=more]').setAttribute('aria-expanded',String(open));
    }
    function createFile(child) {
        const card = el('article',null,(child ? 'download-child' : 'download-entry')+' download-file');
        const icon = el('span',null,'download-icon');
        icon.setAttribute('aria-hidden','true');
        const content = el('div',null,'download-content');
        const name = el('strong',null,'download-name'), status = el('small',null,'download-status');
        const foot = el('div',null,'download-foot'), actions = el('div',null,'download-actions');
        const more = el('button',null,'icon-btn');
        more.type = 'button';
        more.title = i18n.downloadPanelOptions;
        more.dataset.action = 'more';
        more.setAttribute('aria-label',more.title);
        more.append(symbol('dots'));
        const options = el('div',null,'download-options');
        options.append(el('small',i18n.downloadPanelPath,'download-path-label'),el('div',null,'download-location'),
            el('div',null,'download-secondary'));
        more.onclick = () => showOptions(card,options.hidden);
        foot.append(actions,more);
        content.append(name,status,el('progress'),foot);
        card.append(icon,content,options);
        showOptions(card,false);
        return card;
    }
    function progress(bar,target) {
        const amount = busy(target) && measure(target);
        bar.hidden = !amount;
        if (!amount) return;
        bar.max = amount.total;
        bar.value = amount.value;
        bar.setAttribute('aria-label',displayName(target));
    }
    function updateFile(card,job,row) {
        const target = row || job;
        card.dataset.id = target.id ?? target.key;
        card.dataset.state = target.state;
        card.dataset.missing = String(missing(target));
        fileIcon(card.querySelector('.download-icon'),target);
        const name = card.querySelector('.download-name'), filename = displayName(target);
        text(name,filename);
        name.title = filename;
        const actions = actionsFor(job,row);
        const canOpen = actions.some(a => a.id === 'open-file');
        // Available files already say “Open file”. Reserve the secondary line for meaningful detail.
        const details = [!canOpen && rowStatus(target),row?.notice && i18n[row.notice],row?.quality && BiliWorkbench.qualityLabel(row.quality),
            row?.codec,row?.audioCodec !== row?.codec && row?.audioCodec,row?.code].filter(Boolean);
        const status = card.querySelector('.download-status');
        text(status,details.join(' · '));
        status.hidden = !details.length;
        progress(card.querySelector('progress'),target);
        const secondary = a => a.id === 'open-source' || a.id === 'clear';
        renderActions(card.querySelector('.download-actions'),actions.filter(a => !secondary(a)));
        const options = card.querySelector('.download-options');
        const path = target.filename && target.state === 'done' ? location(target,target.destination || job.destination) : '';
        options.querySelector('.download-path-label').hidden = !path;
        text(options.querySelector('.download-location'),path);
        const extra = actions.filter(secondary);
        renderActions(options.querySelector('.download-secondary'),extra);
        const more = card.querySelector('[data-action=more]');
        more.hidden = !extra.length && !path;
        if (more.hidden) showOptions(card,false);
    }
    function renderDetails(entry) {
        const job = entry.job;
        if (!job) return;
        const actions = actionsFor(job);
        if (job.kind === 'images') renderActions(entry.parentElement.querySelector('.batch-shortcuts'),
            entry.open ? [] : actions.filter(a => a.id === 'cancel-batch'));
        if (!entry.open) {
            entry.querySelector('.download-detail > .download-actions').replaceChildren();
            entry.querySelector('.download-children').replaceChildren();
            return;
        }
        const path = entry.querySelector('.download-location');
        text(path,location(job));
        const info = entry.querySelector('.download-batch-status');
        text(info,[job.limit && i18n('batchLimited',String(job.limit)),
            job.current && [job.current.title,transferred(job.current)].join(' · ')].filter(Boolean).join(' · '));
        renderActions(entry.querySelector('.download-actions'),actions);
        const list = entry.querySelector('.download-children');
        const old = new Map(Array.from(list.children,child=>[child.dataset.id,child]));
        const filter = entry.querySelector('select')?.value;
        const rows = job.rows || [];
        const children = (filter && filter !== 'all' ? rows.filter(row=>row.state === filter) : rows).map(row=>{
            const key = String(row.id ?? row.key);
            const child = old.get(key) || createFile(true);
            updateFile(child,job,row);
            return child;
        });
        arrange(list,children);
    }
    function createBatch(job) {
        const entry = el('details',null,'download-group');
        const summary = el('summary'), icon = el('span',null,'download-icon');
        icon.append(symbol(job.kind === 'images' ? 'photos' : 'collection'));
        const caption = el('span',null,'download-content');
        caption.append(el('strong',null,'download-name'),el('small',null,'download-status'),el('progress'));
        summary.append(icon,caption,symbol('chevron'));
        const detail = el('div',null,'download-detail');
        detail.append(el('small',null,'download-location'),el('small',null,'download-batch-status'),el('div',null,'download-actions'));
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
        if (job.kind === 'images') {
            const card = el('div',null,'download-entry image-batch-entry');
            card.append(entry,el('div',null,'download-actions batch-shortcuts'));
            return card;
        }
        entry.classList.add('download-entry');
        return entry;
    }
    function item(job) {
        let card = entries.get(job.id);
        const batch = job.kind === 'images' || job.kind === 'bili';
        if (!card) {
            card = batch ? createBatch(job) : createFile(false);
            entries.set(job.id,card);
        }
        card.dataset.kind = job.kind;
        if (!batch) {
            updateFile(card,job);
            return card;
        }
        card.dataset.id = job.id;
        card.dataset.state = job.state;
        const entry = card.matches('details') ? card : card.querySelector('details');
        entry.job = job;
        const summary = entry.firstElementChild;
        text(summary.querySelector('.download-name'),displayName(job));
        text(summary.querySelector('.download-status'),groupSummary(job));
        progress(summary.querySelector('progress'),job);
        renderDetails(entry);
        return card;
    }
    const locale = chrome.i18n.getUILanguage();
    const dateFormat = new Intl.DateTimeFormat(locale,{year:'numeric',month:'short',day:'numeric'});
    const relative = new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
    function render() {
        const active = jobs.filter(busy);
        toolbar(active);
        if (panel.hidden || !fullList) return;
        const focusedControl = document.activeElement;
        const focused = focusedControl.closest('.download-child,.download-entry');
        if (scroll.hidden) {
            scroll.hidden = false;
            scroll.scrollTop = 0;
        }
        $id('downloads-empty').hidden = loadingError || !!jobs.length;
        activeSection.hidden = !active.length;
        history.hidden = active.length === jobs.length;
        $id('downloads-clear').hidden = history.hidden;
        arrange(activeSection.querySelector('.download-entries'),active.map(item));
        const days = new Map();
        const past = jobs.filter(job=>!busy(job)).sort((a,b)=>(b.endedAt || b.startedAt)-(a.endedAt || a.startedAt));
        const midnight = new Date().setHours(0,0,0,0);
        const yesterday = new Date(midnight); yesterday.setDate(yesterday.getDate()-1);
        const recent = past.slice(0,visibleHistory);
        const compact = visibleHistory === initialHistoryCount;
        const atEnd = recent.length === past.length;
        more.hidden = !compact || atEnd;
        tail.hidden = compact || atEnd;
        for (const job of recent) {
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
        const ids = new Set([...active,...recent].map(job=>job.id));
        for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id);
        if (focused && document.activeElement === document.body) {
            const target = focusedControl.isConnected ? focusedControl :
                focused.isConnected && focused.querySelector('[data-action=more]:not([hidden]),summary') || $id('downloads-close');
            target.focus({preventScroll:true});
        }
    }
    async function refresh(refreshFiles = false) {
        if (refreshFiles) checkFiles = true;
        if (fetching) {dirty = true;return;}
        clearTimeout(pollTimer);
        fetching = true;
        try {
            const overview = panel.hidden;
            const refreshFilesNow = !overview && checkFiles;
            if (refreshFilesNow) checkFiles = false;
            const result = await chrome.runtime.sendMessage({downloadHistory:'list',overview,refreshFiles:refreshFilesNow});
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
        historyObserver.disconnect();
        tail.hidden = true;
        dismissedThrough = Date.now();
        panel.hidden = true;
        for (const group of panel.querySelectorAll('.download-group[open]')) group.open = false;
        for (const button of panel.querySelectorAll('[data-action=more][aria-expanded=true]'))
            showOptions(button.closest('.download-file'),false);
        toggle.setAttribute('aria-expanded','false');
        if (focus) toggle.focus({preventScroll:true});
    }
    toggle.onclick = () => {
        if (!panel.hidden) return closePanel(true);
        $id('more').open = false;
        panel.hidden = false;
        toggle.setAttribute('aria-expanded','true');
        fullList = false;
        visibleHistory = initialHistoryCount;
        scroll.hidden = true;
        $id('downloads-clear').hidden = true;
        text(message,i18n.loading);
        render();
        refresh(true);
    };
    function appendHistoryPage() {
        historyObserver.disconnect();
        visibleHistory += pageSize;
        render();
        // Recheck the new end even when one page is too short to fill the panel.
        historyObserver.observe(tail);
    }
    more.onclick = event => {
        appendHistoryPage();
        if (event.detail === 0) {
            const firstAdded = history.querySelectorAll('.download-entry')[initialHistoryCount];
            firstAdded?.querySelector('summary,button:not([hidden])')?.focus();
        }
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
        if (e.key !== 'Escape' || panel.hidden || document.querySelector('dialog[open]')) return;
        e.preventDefault();
        const card = e.target.closest('.download-file');
        if (card && !card.querySelector('.download-options').hidden) {
            showOptions(card,false);
            card.querySelector('[data-action=more]').focus();
        } else closePanel(true);
    });
    document.addEventListener('focusin',e=>{
        if (e.target.closest('dialog[open]')) return;
        if (e.target !== toggle && !panel.contains(e.target)) closePanel(false);
    });
    chrome.runtime.onMessage.addListener(m=>{if (m.downloadHistory === 'updated') refresh();});
    document.addEventListener('visibilitychange',()=>{
        dismissedThrough = Date.now();
        toolbar(jobs.filter(busy));
        if (!document.hidden) refresh(!panel.hidden);
    });
    refresh();
})();
