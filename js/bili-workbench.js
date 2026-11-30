'use strict';

globalThis.BiliWorkbench = (() => {
    const ui = id => document.getElementById('bili-'+id);
    const bench = ui('workbench');
    const selected = new Map(), consoles = new Map();
    let expandedPages;
    let source, opened, catalog, group, anchor, current, temporary, discovery, revision = 0, loading = false, auto, submitting = false;
    let folderLabel = i18n.folderBrowser, statusKey = '';
    const defaults = {mode:'full',quality:'0',codec:'auto',audio:'best',subfolder:true,prefix:true};
    let policy = {...defaults};
    const options = {
        mode:[['full',i18n.batchFull],['audio',i18n.mediaAudioOnly],['video',i18n.mediaVideoOnly]],
        quality:[['0',i18n.batchHighest],['127','8K'],['120','4K'],['116','1080P60'],['112',i18n.batchHighBitrate],['80','1080P'],['64','720P'],['32','480P']],
        codec:[['auto',i18n.batchAutoCodec],['H.264','H.264'],['H.265','HEVC'],['AV1','AV1']],
        audio:[['aac',i18n.batchAac],['best',i18n.batchBestAudio]]
    };
    const word = (key,...args) => i18n(key,args.map(String));
    const note = message => { ui('note').textContent = message || ''; };
    function button(label,fn) {
        const b = el('button',label);
        b.type = 'button'; b.onclick = fn; return b;
    }
    async function pageSnapshot(s,summary) {
        const [result] = await chrome.scripting.executeScript({target:{tabId:s.id,frameIds:[0]},world:'MAIN',
            func:BiliCatalog.snapshot,args:[s.r,summary]}).catch(() => []);
        if (result?.result && s !== source) return;
        return result?.result;
    }
    function entry() {
        const s = source;
        ui('entry').hidden = !s || s.r.kind === 'video' && !s.hint;
        if (s) ui('entry').querySelector('span').textContent = [s.hint?.title || i18n[BiliCatalog.names[s.r.kind]],
            s.hint?.count && word('batchCount',s.hint.count)].filter(Boolean).join(' · ');
        if (bench.hidden) return;
        const same = s && (catalog?.key === s.hint?.key || opened?.r.key === s.r.key ||
            s.r.kind === 'pgc' && s.r.episodeId && catalog?.groups.some(g => g.items.some(row=>row.epId === s.r.episodeId)));
        ui('new').hidden = !!same || s?.r.kind === 'video' && !s.probed && !s.hint;
        ui('new').textContent = i18n[!s || ui('entry').hidden ? 'batchOtherPage' : 'batchNew'];
        if (same && s.r.kind === 'video' && !currentVideo) playing({id:s.r.id,part:s.r.part});
        if (same && s.r.episodeId) playing({episodeId:s.r.episodeId});
    }
    function hint(r,data) {
        if (!r || !source || source.r !== r || !data) return;
        source.hint = data; entry();
    }
    function publicData(r,data) {
        if (!source || source.r !== r) return;
        if (r.kind === 'video' && data.bvid !== r.id && 'av'+data.aid !== r.id.toLowerCase()) return;
        if (r.kind === 'pgc' && r.seasonId && String(data.season_id) !== r.seasonId) return;
        source.data = data;
        if (r.kind === 'pgc') hint(r,{key:'pgc/'+data.season_id,title:data.season_title || data.title,count:
            (data.episodes?.length || 0)+(data.section || []).reduce((n,s)=>n+(s.episodes?.length || 0),0)});
        if (r.kind === 'video' && (data.ugc_season || data.pages?.length > 1 || data.videos > 1))
            hint(r,{key:data.ugc_season ? 'ugc/'+data.ugc_season.id : 'video/'+(data.bvid || r.id),
                title:data.ugc_season?.title || data.title,count:data.ugc_season?.ep_count || data.pages?.length || data.videos});
    }
    function navigate(r,id,epoch) {
        const s = r && {r,id,epoch};
        source = s; current = null; entry();
        if (!bench.hidden) renderRows();
        if (r && ['video','pgc'].includes(r.kind)) pageSnapshot(s,true).then(data => {
            if (s !== source || s.epoch !== generation) return;
            s.probed = true;
            if (data && !s.data) hint(r,data); else entry();
        });
    }
    function isCurrent(row) {
        if (!current) return false;
        if (row.epId) return String(row.epId) === String(current.episodeId);
        if (row.cid && current.cid && (row.expanded || current.id !== row.bvid && current.id !== 'av'+row.aid))
            return String(row.cid) === String(current.cid);
        return [row.bvid,'av'+row.aid].includes(current.id) && (!row.expanded || row.part === (Number(current.part) || 1));
    }
    function playing(info) {
        if (bench.hidden) return;
        const candidate = {...info,part:source?.r.part};
        if (['id','cid','episodeId','part'].every(k => current?.[k] === candidate[k])) return;
        current = candidate; renderRows();
    }
    function filtered() {
        const query = ui('search').value.trim().toLocaleLowerCase();
        return (group?.items || []).map((row,i) => ({row,index:i+1})).filter(({row,index}) =>
            !query || row.title.toLocaleLowerCase().includes(query) || String(index) === query);
    }
    function choose(row,value,groupKey = group.key) {
        if (row.invalid) return;
        if (!value) selected.delete(row.key);
        else if (!selected.has(row.key)) selected.set(row.key,groupKey);
    }
    function tabs() {
        const box = ui('tabs');
        box.replaceChildren(); box.hidden = !(catalog?.groups.length > 1);
        if (box.hidden) return;
        for (const g of catalog.groups) {
            const n = g.items.filter(r => selected.has(r.key)).length;
            const b = button(g.title+' · '+n,() => {
                auto = null; group = g; anchor = null; note(); renderRows();
                if (!g.page && g.more) loadPage();
            });
            b.setAttribute('aria-pressed',String(g === group)); box.append(b);
        }
    }
    function badge(text) { return el('span',text,'work-badge'); }
    function states() {
        const map = new Map();
        for (const b of mediaJobs) if (b.batch && b.catalog === catalog?.key)
            for (const r of b.rows) map.set(r.key,r.state);
        return map;
    }
    function renderRows() {
        if (bench.hidden) return;
        const box = ui('rows'), focus = box.contains(document.activeElement) && document.activeElement.closest('[data-key]')?.dataset.key;
        const list = filtered(), badges = states(), display = document.createDocumentFragment();
        for (const {row,index} of list) {
            const line = el('div',null,'episode-row'); line.dataset.key = row.key;
            const check = el('input'); check.type = 'checkbox'; check.checked = selected.has(row.key); check.disabled = !!row.invalid;
            check.setAttribute('aria-label',row.title);
            const label = el('div',null,'episode-text');
            label.append(el('span',row.title));
            const meta = el('small');
            if (row.duration > 0) {
                const seconds = Math.floor(row.duration);
                meta.append(document.createTextNode(Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')));
            }
            if (isCurrent(row)) meta.append(badge(i18n.batchCurrent));
            if (row.vip) meta.append(badge(i18n.batchVip));
            if (row.invalid) { line.classList.add('invalid'); meta.append(badge(i18n[row.unsupported ? 'batchOtherType' : 'batchInvalid'])); }
            if (row.parts > 1) meta.append(badge(i18n.batchParts));
            const state = badges.get(row.key);
            if (['queued','done','active'].includes(state)) meta.append(badge(i18n[state === 'done' ? 'downloaded' : state === 'active' ? 'sideDownloading' : 'mediaQueued']));
            if (!row.expanded && !row.invalid && (row.parts > 1 || !row.parts && ['space','season','series','favorites'].includes(opened?.r.kind))) {
                const expand = button(i18n.batchExpandParts,event => { event.stopPropagation(); expandRow(row,expand); });
                expand.className = 'text-btn'; meta.append(expand);
            }
            label.append(meta); line.append(check,el('span',String(index),'episode-number'),label);
            line.onclick = event => {
                if (row.invalid) return;
                const value = !selected.has(row.key);
                const prior = event.shiftKey && list.findIndex(e=>e.row.key === anchor);
                if (event.shiftKey && prior >= 0) {
                    const to = list.findIndex(e=>e.row === row);
                    for (const entry of list.slice(Math.min(prior,to),Math.max(prior,to)+1)) choose(entry.row,value);
                } else choose(row,value);
                anchor = row.key; renderRows();
            };
            display.append(line);
        }
        box.replaceChildren(display);
        if (focus) [...box.children].find(n=>n.dataset.key === focus)?.querySelector('input')?.focus({preventScroll:true});
        if (!list.length && !loading) box.append(el('p',i18n.batchEmpty,'work-empty'));
        tabs();
        ui('count').textContent = group ? word('batchCount',group.total > group.items.length ? group.items.length+' / '+group.total : group.items.length) : '';
        ui('all').textContent = word('batchSelectVisible',list.filter(e=>!e.row.invalid).length);
        ui('from').hidden = !list.some(e=>isCurrent(e.row));
        ui('pages').hidden = !group?.more && !auto;
        ui('next').disabled = loading || !!auto;
        ui('load-all').disabled = loading && !auto;
        ui('load-all').textContent = i18n[auto ? 'batchStopLoad' : 'batchLoadAll'];
        ui('refresh').disabled = loading;
        ui('start').disabled = !selected.size || submitting || loading && !!discovery;
        ui('start').textContent = word('batchStart',selected.size);
    }
    async function expandRow(row,button) {
        const g = group, token = revision;
        button.disabled = true;
        try {
            const children = await BiliCatalog.expand(row,expandedPages);
            if (token !== revision) return;
            const at = g.items.indexOf(row);
            if (at < 0) return;
            if (selected.delete(row.key)) children.forEach(r=>choose(r,true,g.key));
            g.items.splice(at,1,...children); renderRows();
        } catch (error) { if (token === revision) note(error.message); button.disabled = false; }
    }
    async function loadPage() {
        if (loading || !group?.more) return false;
        const token = revision, g = group;
        loading = true; renderRows();
        try { await BiliCatalog.next(g,opened.r); return true; }
        catch (error) { if (token === revision) note(error.message); return false; }
        finally { if (token === revision) {
            loading = false; renderRows();
            if (group !== g && group?.more && !group.page) loadPage();
        } }
    }
    async function open(s,refresh = false) {
        if (!s) return;
        const token = ++revision;
        discovery?.abort(); const controller = discovery = new AbortController();
        const previous = refresh && catalog;
        auto = null; loading = true; opened = s;
        if (!refresh) {
            selected.clear(); group = catalog = anchor = temporary = null;
            expandedPages = s.r.kind === 'video' ? new Map() : null;
            ui('search').value = ui('range').value = '';
            ui('policy').hidden = true; ui('adjust').setAttribute('aria-expanded','false');
        }
        bench.hidden = false; document.body.classList.add('workbench-open');
        ui('title').textContent = s.hint?.title || i18n[BiliCatalog.names[s.r.kind]];
        ui('new').hidden = true; note(i18n.batchLoading); renderRows(); renderPolicy();
        try {
            const local = ['video','pgc'].includes(s.r.kind) ? await pageSnapshot(s,false) : null;
            const embedded = s.r.kind === 'pgc' ? local?.episodes?.length && (local.complete || !s.data?.episodes?.length) :
                local?.pages?.length || local?.ugc_season;
            controller.signal.throwIfAborted();
            const data = await BiliCatalog.load(s.r,refresh ? null : embedded ? local : s.data,expandedPages);
            if (previous && !['video','pgc'].includes(s.r.kind)) {
                for (const g of data.groups) {
                    const old = previous.groups.find(old=>old.key === g.key);
                    if (!old) continue;
                    while (g.more && g.page < old.page) {
                        await new Promise(resolve=>setTimeout(resolve,650));
                        controller.signal.throwIfAborted(); await BiliCatalog.next(g,s.r);
                    }
                    const expanded = new Set(old.items.filter(row=>row.expanded).map(row=>row.bvid || row.aid));
                    for (const row of [...g.items]) if (!row.invalid && expanded.has(row.bvid || row.aid)) {
                        controller.signal.throwIfAborted();
                        const parts = await BiliCatalog.expand(row);
                        g.items.splice(g.items.indexOf(row),1,...parts);
                    }
                }
            }
            if (revision !== token) return;
            const oldGroup = group?.key;
            catalog = data; current = currentVideo || {episodeId:s.r.episodeId,id:s.r.id,part:s.r.part};
            group = data.groups.find(g=>g.key === oldGroup) || data.groups.find(g=>g.items.some(isCurrent)) || data.groups[0];
            if (refresh) {
                const owners = new Map();
                for (const g of data.groups) for (const row of g.items) {
                    if (!row.invalid && selected.has(row.key) && (!owners.has(row.key) || selected.get(row.key) === g.key))
                        owners.set(row.key,g.key);
                }
                selected.clear();
                for (const [key,owner] of owners) selected.set(key,owner);
            }
            ui('title').textContent = data.title; note();
        } catch (error) { if (revision === token) note(error.message); }
        finally { if (revision === token) { discovery = null; loading = false; renderRows(); entry(); } }
    }
    function close() {
        revision++; discovery?.abort(); auto = null; loading = false; bench.hidden = true;
        document.body.classList.remove('workbench-open');
        ui('entry').focus({preventScroll:true});
    }
    function ranges() {
        const max = group?.items.length || 0;
        const input = ui('range').value.normalize('NFKC').replace(/[、；;]/g,',').replace(/[~～–—至]/g,'-');
        const chosen = [];
        for (const piece of input.split(',')) {
            const m = /^(\d+)?(?:\s*(-)\s*(\d+)?)?$/.exec(piece.trim());
            if (!m || !m[1] && !m[3]) { note(word('batchBadRange',piece.trim() || '…',max)); return; }
            const a = Number(m[1] || 1), b = Number(m[2] ? m[3] || max : a);
            if (a < 1 || b < 1 || a > max || b > max) { note(word('batchBadRange',piece,max)); return; }
            chosen.push([Math.min(a,b),Math.max(a,b)]);
        }
        for (const {row,index} of filtered()) if (chosen.some(([a,b]) => index >= a && index <= b)) choose(row,true);
        note(); renderRows();
    }
    function renderPolicy() {
        const labels = [];
        for (const [name,items] of Object.entries(options)) {
            const select = ui(name); select.value = policy[name];
            select.parentElement.hidden = policy.mode === 'audio' && ['quality','codec'].includes(name) || policy.mode === 'video' && name === 'audio';
            if (!select.parentElement.hidden && (name !== 'audio' || policy.mode === 'audio'))
                labels.push(items.find(([value])=>value === policy[name])?.[1]);
        }
        ui('subfolder').checked = policy.subfolder; ui('prefix').checked = policy.prefix;
        ui('folder').disabled = typeof showDirectoryPicker !== 'function';
        ui('default').hidden = !temporary;
        labels.push(temporary?.name || folderLabel);
        ui('summary').textContent = labels.join(' · '); ui('summary').title = labels.join(' · ');
        ui('adjust').textContent = i18n[ui('policy').hidden ? 'batchAdjust' : 'batchCollapse'];
    }
    async function folderSettings() {
        const cfg = await SnagFolders.settings();
        folderLabel = cfg.mode === 'local' ? cfg.handle?.name || i18n.folderLocal : cfg.relative || i18n.folderBrowser;
        renderPolicy();
    }
    const ready = chrome.storage.local.get('biliBatchPolicy').then(value => {
        policy = {...defaults,...value.biliBatchPolicy}; renderPolicy();
    });
    for (const [name,items] of Object.entries(options)) {
        ui(name).append(...items.map(([value,label])=>new Option(label,value)));
    }
    for (const name of Object.keys(defaults)) ui(name).onchange = async () => {
        await ready;
        policy[name] = ui(name).type === 'checkbox' ? ui(name).checked : ui(name).value;
        renderPolicy(); await chrome.storage.local.set({biliBatchPolicy:policy});
    };
    ui('entry').onclick = () => { open(source); ui('back').focus(); };
    ui('back').onclick = close;
    ui('new').onclick = () => source && !ui('entry').hidden ? open(source) : close();
    ui('refresh').onclick = () => open(opened,true);
    ui('search').oninput = () => { anchor = null; renderRows(); };
    ui('clear-search').onclick = () => { ui('search').value = ''; ui('search').focus(); renderRows(); };
    ui('apply').onclick = ranges;
    ui('range').onkeydown = e => { if (e.key === 'Enter') ranges(); };
    ui('all').onclick = () => { filtered().forEach(e=>choose(e.row,true)); renderRows(); };
    ui('invert').onclick = () => { filtered().forEach(e=>choose(e.row,!selected.has(e.row.key))); renderRows(); };
    ui('clear').onclick = () => { anchor = null; selected.clear(); renderRows(); };
    ui('from').onclick = () => { const list = filtered(); list.slice(list.findIndex(e=>isCurrent(e.row))).forEach(e=>choose(e.row,true)); renderRows(); };
    ui('next').onclick = loadPage;
    ui('load-all').onclick = async () => {
        if (auto) { auto = null; renderRows(); return; }
        const token = auto = {};
        while (auto === token && group?.more && await loadPage()) {
            if (group.more) await new Promise(resolve=>setTimeout(resolve,650));
        }
        if (auto === token) auto = null;
        renderRows();
    };
    ui('adjust').onclick = () => {
        ui('policy').hidden = !ui('policy').hidden; ui('adjust').setAttribute('aria-expanded',String(!ui('policy').hidden)); renderPolicy();
    };
    ui('folder').onclick = async () => {
        try { temporary = await SnagFolders.pick() || temporary; renderPolicy(); }
        catch (error) { note(i18n[error.message] || error.message); }
    };
    ui('default').onclick = () => { temporary = null; renderPolicy(); };
    document.addEventListener('keydown',e => {
        if (bench.hidden || e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
        e.preventDefault();
        if ([ui('search'),ui('range')].includes(e.target) && e.target.value) { e.target.value = ''; note(); renderRows(); }
        else close();
    });
    ui('start').onclick = async () => {
        if (!selected.size || submitting || !catalog) return;
        submitting = true; renderRows();
        try {
            const unique = new Map();
            const owners = new Set(selected.values());
            const numberingGroups = owners.size === 1 ? catalog.groups.filter(g=>owners.has(g.key)) : catalog.groups;
            for (const g of numberingGroups) for (const [i,row] of g.items.entries()) {
                if (!unique.has(row.key)) unique.set(row.key,{...row,index:owners.size === 1 ? i+1 : unique.size+1});
            }
            const items = [...unique.values()].filter(row=>selected.has(row.key) && !row.invalid);
            const request = {title:catalog.title,catalog:catalog.key,items,policy:{...policy}};
            if (batchCaptured && items.some(row=>row.cid === batchCaptured.cid)) request.captured = batchCaptured;
            const id = await withDestination(true,temporary,destination=>{
                if (items.length > 50 && !confirm(word('batchConfirm',items.length))) return;
                return mediaCommand('batchStart',{request:{...request,destination}});
            });
            if (id) close();
        } catch (error) { note(error.message); }
        finally { submitting = false; renderRows(); }
    };
    new BroadcastChannel('snag-folder-settings').onmessage = folderSettings;
    folderSettings().catch(()=>{});

    const statesText = {queued:'mediaQueued',active:'sideDownloading',failed:'batchFailed',skipped:'batchSkipped',done:'downloaded',removed:'batchRemoved',
        running:'batchRunning',paused:'batchPaused'};
    function qualityLabel(q) {
        return options.quality.find(([id])=>Number(id) === Number(q))?.[1] ||
            ({126:'Dolby Vision',125:'HDR',122:'SDR+',74:'720P60',16:'360P'})[q] || 'QN '+q;
    }
    function consoleCard(b,existing) {
        const state = consoles.get(b.id) || {open:false,filter:'all'};
        consoles.set(b.id,state);
        const card = existing || el('article',null,'task-item batch-console');
        const signature = JSON.stringify([b.state,b.limit,b.destination,b.rows,state.open,state.filter]);
        const current = b.current && b.current.title+' · '+progressLabel(b.current);
        if (card.dataset.detail === signature) {
            const line = card.querySelector('.console-current');
            line.textContent = current || ''; line.hidden = !current;
            return card;
        }
        const scroll = card.querySelector('.console-rows')?.scrollTop || 0;
        card.dataset.detail = signature; card.replaceChildren();
        const command = (action,key) => mediaCommand('batchControl',{id:b.id,action,key}).catch(error=>say(error.message));
        const count = name => b.rows.filter(r=>r.state === name).length;
        const head = el('div',null,'console-head');
        const stateLabel = b.state === 'done' && count('done') !== b.rows.length ? 'batchEnded' : statesText[b.state];
        head.append(el('strong',b.title),badge(i18n[stateLabel]));
        const progress = el('progress'); progress.max = b.rows.length;
        progress.value = b.rows.length-count('queued')-count('active');
        progress.setAttribute('aria-label',b.title);
        const stats = word('batchStats',count('done'),count('queued'),count('failed'),count('skipped'));
        card.append(head,progress,el('small',stats));
        if (b.destination) {
            const folder = [b.destination.folder || i18n.folderBrowser,...b.destination.path.split('/')].filter(Boolean).join(' / ');
            card.append(el('small',word('batchDestination',folder),'console-folder'));
        }
        const line = el('p',current,'console-current'); line.hidden = !current; card.append(line);
        if (b.limit) card.append(el('p',word('batchLimited',b.limit),'limit-notice'));
        const actions = el('div',null,'work-tools');
        if (b.state !== 'done') actions.append(button(i18n[b.state === 'paused' ? 'batchResume' : 'batchPause'],()=>command(b.state === 'paused' ? 'resume' : 'pause')));
        if (count('failed')) actions.append(button(i18n.batchRetryFailed,()=>command('retry')));
        if (b.state !== 'done') actions.append(button(i18n.batchCancelRemaining,()=>command('cancel')));
        else actions.append(button(i18n.batchClearRecord,()=>{ consoles.delete(b.id); command('clear'); }));
        const toggle = button(i18n[state.open ? 'batchCollapse' : 'batchDetails'],()=>{ state.open = !state.open; consoleCard(b,card); });
        toggle.setAttribute('aria-expanded',String(state.open)); actions.append(toggle); card.append(actions);
        if (!state.open) return card;
        const select = el('select'); select.setAttribute('aria-label',i18n.filter);
        for (const key of ['all','active','failed','skipped','done']) select.add(new Option(key === 'all' ? i18n.sideAll : i18n[statesText[key]],key));
        select.value = state.filter; select.onchange = () => { state.filter = select.value; consoleCard(b,card); };
        const list = el('div',null,'console-rows');
        for (const r of b.rows.filter(row=>state.filter === 'all' || row.state === state.filter)) {
            const line = el('div',null,'console-row');
            line.append(el('span',r.title),el('small',[i18n[statesText[r.state]],r.quality && qualityLabel(r.quality),r.codec,
                r.audioCodec !== r.codec && r.audioCodec,r.size && bytes(r.size),r.error && (i18n[r.error] || r.error),r.code].filter(Boolean).join(' · ')));
            if (r.state === 'queued') line.append(button(i18n.batchRemove,()=>command('remove',r.key)));
            if (r.state === 'failed' || r.state === 'skipped') line.append(button(i18n.retryDownload,()=>command('retry',r.key)));
            if (r.fileId != null) line.append(button(i18n.sideShowFile,()=>chrome.downloads.show(r.fileId)));
            list.append(line);
        }
        card.append(select,list); list.scrollTop = scroll; return card;
    }
    function jobsChanged() {
        if (bench.hidden) return;
        const stamp = JSON.stringify([...states()]);
        if (stamp !== statusKey) { statusKey = stamp; renderRows(); }
    }
    return {navigate,hint,publicData,playing,consoleCard,jobsChanged};
})();
