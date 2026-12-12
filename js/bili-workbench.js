'use strict';

globalThis.BiliWorkbench = (() => {
    const ui = id => document.getElementById('bili-'+id);
    const bench = ui('workbench');
    const selected = new Map();
    const covers = new WeakMap();
    const groupButtons = new WeakMap();
    const collapsed = new Set(), collapsedMatches = new Set(), pendingParts = new WeakSet();
    const parentChecks = new Map();
    let matchingRows = [];
    let expandedPages;
    let source, opened, catalog, group, anchor, current, temporary, discovery, revision = 0, loading = false, auto, submitting = false;
    let folderRoot = i18n.folderBrowser, folderPath = '', statusKey = '';
    const defaults = {mode:'full',quality:'0',codec:'auto',audio:'best',subfolder:true,prefix:true,comments:false,subtitles:false};
    const languageNames = new Map(), samples = new Map();
    let languageRevision = 0;
    let policy = {...defaults,languages:'all'};
    const options = {
        mode:[['full',i18n.batchFull],['ass',i18n.mediaDanmakuOnly+' (ASS)'],
            ['audio',i18n.mediaAudioOnly],['video',i18n.mediaVideoOnly]],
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
    function catalogEntries(items) {
        const entries = [], families = new Map();
        for (const row of items) {
            if (!row.parent) { entries.push({row}); continue; }
            let entry = families.get(row.parent.key);
            if (!entry) {
                entry = {row:row.parent,parts:[]};
                families.set(row.parent.key,entry); entries.push(entry);
            }
            entry.parts.push(row);
        }
        return entries;
    }
    function showFirstRow() {
        anchor = null;
        ui('list').scrollTop = 0;
        renderRows();
    }
    function clearSearch() {
        const search = ui('search');
        search.value = '';
        search.focus({preventScroll:true});
        showFirstRow();
    }
    function choose(row,value,groupKey = group.key) {
        if (row.invalid) return;
        if (!value) selected.delete(row.key);
        else if (!selected.has(row.key)) selected.set(row.key,groupKey);
    }
    function tabs() {
        const box = ui('tabs');
        box.hidden = !(catalog?.groups.length > 1);
        if (box.hidden) { box.replaceChildren(); return; }
        const buttons = catalog.groups.map(g => {
            const n = g.items.filter(r => selected.has(r.key)).length;
            let b = groupButtons.get(g);
            if (!b) {
                b = button(g.title,() => {
                    auto = null; group = g; note(); showFirstRow();
                    if (!g.page && g.more) loadPage();
                });
                groupButtons.set(g,b);
            }
            b.textContent = n ? g.title+' · '+n : g.title;
            b.setAttribute('aria-pressed',String(g === group));
            return b;
        });
        if (buttons.some((b,i)=>box.children[i] !== b) || box.children.length !== buttons.length) box.replaceChildren(...buttons);
    }
    function selectionState() {
        tabs();
        ui('clear').disabled = !selected.size;
        ui('start').disabled = !selected.size || submitting || loading && !!discovery || needsLanguage();
        ui('start').lastElementChild.textContent = word('batchStart',selected.size);
    }
    function markParent(check,parts) {
        const count = parts.reduce((n,row)=>n+Number(selected.has(row.key)),0);
        check.checked = count > 0 && count === parts.length;
        check.indeterminate = count > 0 && count < parts.length;
    }
    function updateSelection() {
        for (const line of ui('rows').querySelectorAll('.episode-row')) line.firstElementChild.checked = selected.has(line.dataset.key);
        for (const [check,parts] of parentChecks) markParent(check,parts);
        selectionState();
    }
    function badge(text) { return el('span',text,'work-badge'); }
    function episodeCover(row) {
        let box = covers.get(row);
        if (!box) {
            box = el('span',null,'episode-cover');
            box.setAttribute('aria-hidden','true');
            box.dataset.medium = 'img';
            box.dataset.preview = row.cover;
            covers.set(row,box);
        }
        if (row.cover && !box.firstElementChild && !box.classList.contains('placeholder')) thumbs.observe(box);
        return box;
    }
    function unobserveCovers(container = ui('rows')) {
        for (const box of container.querySelectorAll('.episode-cover')) thumbs.unobserve(box);
    }
    function states() {
        const map = new Map();
        for (const b of mediaJobs) if (b.batch && b.catalog === catalog?.key)
            for (const r of b.rows) map.set(r.key,r.state);
        return map;
    }
    function episodeMeta(row,partCount,currentMark) {
        const meta = el('small');
        if (row.duration > 0) {
            const seconds = Math.floor(row.duration);
            const time = el('time',Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'));
            time.dateTime = 'PT'+seconds+'S'; meta.append(time);
        }
        if (currentMark) meta.append(currentMark);
        if (row.vip) meta.append(badge(i18n.batchVip));
        if (row.invalid) meta.append(badge(i18n[row.unsupported ? 'batchOtherType' : 'batchInvalid']));
        if (partCount) meta.append(badge(word('batchPartCount',partCount)));
        return meta;
    }
    function episodeRow(row,index,badges,hasCovers) {
        const line = el('div',null,'episode-row'); line.dataset.key = row.key;
        const check = el('input'); check.type = 'checkbox'; check.checked = selected.has(row.key); check.disabled = !!row.invalid;
        check.setAttribute('aria-label',row.title);
        const label = el('div',null,'episode-text');
        label.append(el('span',row.parent ? row.partTitle : row.title));
        const currentMark = isCurrent(row) && badge(i18n.batchCurrent);
        const partCount = !row.expanded && row.parts > 1 ? row.parts : 0;
        const meta = episodeMeta(row,partCount,currentMark);
        if (currentMark) line.setAttribute('aria-current','true');
        if (row.invalid) line.classList.add('invalid');
        const state = badges.get(row.key);
        if (['queued','done','active'].includes(state)) meta.append(badge(i18n[state === 'done' ? 'downloaded' : state === 'active' ? 'sideDownloading' : 'mediaQueued']));
        if (!row.expanded && !row.invalid && (row.parts > 1 || !row.parts && ['space','season','series','favorites'].includes(opened?.r.kind))) {
            const expand = button(i18n.batchExpandParts,event => { event.stopPropagation(); expandRow(row,expand); });
            expand.className = 'text-btn part-action load-parts'; expand.disabled = pendingParts.has(row);
            expand.setAttribute('aria-expanded','false'); meta.append(expand);
        }
        label.append(meta); line.append(check,el('span',String(index),'episode-number'));
        if (hasCovers) line.append(episodeCover(row));
        line.append(label);
        line.onclick = event => {
            if (row.invalid) return;
            const value = !selected.has(row.key);
            const prior = event.shiftKey && matchingRows.findIndex(r=>r.key === anchor);
            if (event.shiftKey && prior >= 0) {
                const to = matchingRows.indexOf(row);
                for (const part of matchingRows.slice(Math.min(prior,to),Math.max(prior,to)+1)) choose(part,value);
            } else choose(row,value);
            anchor = row.key; updateSelection();
        };
        return line;
    }
    function partGroup(row,index,parts,total,badges,hasCovers,folds) {
        const key = group.key+'/'+row.key;
        const section = el('section',null,'part-group'), header = el('div',null,'part-header');
        const check = el('input'); check.type = 'checkbox'; check.disabled = !!row.invalid;
        check.setAttribute('aria-label',i18n.sideSelect+' · '+row.title);
        check.onchange = () => { parts.forEach(part=>choose(part,check.checked)); anchor = null; updateSelection(); };
        parentChecks.set(check,parts); markParent(check,parts);
        const toggle = button(null,() => {
            if (children.hidden) folds.delete(key); else folds.add(key);
            showParts(!folds.has(key));
            updateVisibleCount();
        });
        const children = el('div',null,'episode-parts');
        children.id = 'parts-'+(row.bvid || 'av'+row.aid);
        section.dataset.archive = row.key;
        toggle.className = 'part-toggle';
        toggle.setAttribute('aria-controls',children.id);
        const caption = el('span',null,'episode-text');
        const currentMark = parts.some(isCurrent) && badge(i18n.batchCurrent);
        const meta = episodeMeta(row,parts.length === total ? total : parts.length+' / '+total,currentMark);
        const action = el('span',null,'part-action');
        meta.append(action);
        caption.append(el('span',row.title),meta);
        toggle.append(el('span',String(index),'episode-number'));
        if (hasCovers) toggle.append(episodeCover(row));
        toggle.append(caption);
        const select = el('label'); select.append(check);
        header.append(select,toggle); section.append(header,children);
        function showParts(open) {
            section.classList.toggle('collapsed',!open);
            toggle.setAttribute('aria-expanded',String(open));
            action.textContent = toggle.title = open ? i18n.batchCollapse : i18n.batchExpandParts;
            children.hidden = !open;
            if (currentMark) {
                currentMark.hidden = open;
                if (open) header.removeAttribute('aria-current');
                else header.setAttribute('aria-current','true');
            }
            if (open) children.replaceChildren(...parts.map(part=>episodeRow(part,'P'+part.part,badges,hasCovers)));
            else { unobserveCovers(children); children.replaceChildren(); }
        }
        showParts(!folds.has(key));
        return section;
    }
    function updateVisibleCount() {
        const checks = ui('rows').querySelectorAll('.episode-row > input:enabled, .part-group.collapsed .part-header input:enabled');
        ui('all').textContent = word('batchSelectVisible',checks.length);
    }
    function renderRows() {
        if (bench.hidden) return;
        const box = ui('rows'), active = document.activeElement;
        const focus = box.contains(active) && active.closest('[data-key],[data-archive]');
        const query = ui('search').value.trim().toLocaleLowerCase();
        const entries = catalogEntries(group?.items || []), badges = states(), display = document.createDocumentFragment();
        const hasCovers = group?.items.some(row=>row.cover || row.parent?.cover);
        box.classList.toggle('has-covers',!!hasCovers);
        unobserveCovers(); parentChecks.clear(); matchingRows = [];
        for (const [i,{row,parts}] of entries.entries()) {
            const index = i+1, match = String(index) === query || row.title.toLocaleLowerCase().includes(query);
            if (parts) {
                const results = match ? parts : parts.filter(p=>p.partTitle.toLocaleLowerCase().includes(query) || 'p'+p.part === query);
                if (!results.length) continue;
                matchingRows.push(...results);
                display.append(partGroup(row,index,results,parts.length,badges,hasCovers,query ? collapsedMatches : collapsed));
            } else if (match) {
                matchingRows.push(row); display.append(episodeRow(row,index,badges,hasCovers));
            }
        }
        box.replaceChildren(display);
        if (focus) {
            const key = CSS.escape(focus.dataset.key || focus.dataset.archive);
            const target = focus.dataset.archive || active.matches('.load-parts') ? box.querySelector('[data-archive="'+key+'"] .part-header') : null;
            const line = target || box.querySelector('[data-key="'+key+'"]');
            (line?.querySelector(active.matches('button') ? 'button' : 'input') || line?.querySelector('input'))?.focus({preventScroll:true});
        }
        if (!matchingRows.length && !loading) box.append(el('p',i18n.batchEmpty,'work-empty'));
        selectionState();
        ui('clear-search').hidden = !ui('search').value;
        const countLabel = opened?.r.kind === 'pgc' || group?.key === 'parts' ? 'batchCount' : 'batchVideoCount';
        ui('count').textContent = group ? word(countLabel,group.total > entries.length ? entries.length+' / '+group.total : entries.length) : '';
        updateVisibleCount();
        ui('from').hidden = !matchingRows.some(isCurrent);
        ui('pages').hidden = !group?.more && !auto;
        ui('next').disabled = loading || !!auto;
        ui('load-all').disabled = loading && !auto;
        ui('load-all').textContent = i18n[auto ? 'batchStopLoad' : 'batchLoadAll'];
        ui('refresh').disabled = loading;
    }
    async function expandRow(row,button) {
        const g = group, token = revision;
        if (pendingParts.has(row)) return;
        const focused = document.activeElement === button;
        button.disabled = true; pendingParts.add(row);
        try {
            const children = await BiliCatalog.expand(row,expandedPages);
            if (token !== revision) return;
            const at = g.items.indexOf(row);
            if (at < 0) return;
            if (selected.get(row.key) === g.key) {
                selected.delete(row.key); children.forEach(r=>choose(r,true,g.key));
            }
            g.items.splice(at,1,...children); renderRows();
            if (samples.size) updateSamples();
            if (focused && g === group && document.activeElement === document.body) {
                const key = CSS.escape(row.key);
                ui('rows').querySelector('[data-archive="'+key+'"] .part-toggle, [data-key="'+key+'"] input')?.focus({preventScroll:true});
            }
        } catch (error) { if (token === revision) note(error.message); }
        finally { pendingParts.delete(row); if (g.items.includes(row) && token === revision) renderRows(); }
    }
    async function loadPage() {
        if (loading || !group?.more) return false;
        const token = revision, g = group;
        loading = true; note(); renderRows();
        try {
            await BiliCatalog.next(g,opened.r,expandedPages);
            if (token === revision && samples.size) updateSamples();
            return true;
        }
        catch (error) { if (token === revision && group === g) note(error.message); return false; }
        finally { if (token === revision) {
            loading = false; renderRows();
            if (group !== g && group?.more && !group.page) loadPage();
        } }
    }
    async function open(s,refresh = false) {
        if (!s) return;
        closeLanguages();
        languageNames.clear();
        const token = ++revision;
        discovery?.abort(); const controller = discovery = new AbortController();
        const previous = refresh && catalog;
        auto = null; loading = true; opened = s;
        bench.hidden = false; document.body.classList.add('workbench-open');
        if (!refresh) {
            selected.clear(); group = catalog = anchor = temporary = null;
            expandedPages = new Map(); collapsed.clear(); collapsedMatches.clear();
            ui('search').value = '';
            ui('list').scrollTop = 0;
            ui('policy').hidden = true; ui('adjust').setAttribute('aria-expanded','false');
        }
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
                        controller.signal.throwIfAborted(); await BiliCatalog.next(g,s.r,expandedPages);
                    }
                    const expanded = new Set(old.items.filter(row=>row.expanded).map(row=>row.bvid || row.aid));
                    for (const row of [...g.items]) if (!row.invalid && expanded.has(row.bvid || row.aid)) {
                        controller.signal.throwIfAborted();
                        const parts = await BiliCatalog.expand(row,expandedPages);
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
            ui('title').textContent = data.title; renderPolicy(); note();
        } catch (error) { if (revision === token) note(error.message); }
        finally {
            if (revision === token) {
                discovery = null; loading = false; renderRows(); entry();
                if (!refresh && !ui('search').value) ui('rows').querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
            }
        }
    }
    function close() {
        closeLanguages();
        revision++; discovery?.abort(); auto = null; loading = false; bench.hidden = true;
        unobserveCovers();
        document.body.classList.remove('workbench-open');
        ui('entry').focus({preventScroll:true});
    }
    const needsLanguage = () => policy.mode === 'full' && policy.subtitles && !policy.languages.length;
    function closeLanguages() {
        languageRevision++;
        samples.clear();
        ui('language-sample').replaceChildren();
        ui('language-list').replaceChildren();
        ui('language-options').hidden = true;
        ui('choose-languages').setAttribute('aria-expanded','false');
    }
    function savePolicy() {
        renderPolicy();
        selectionState();
        // Never restore a cleared language list as an instruction to download every language.
        const saved = needsLanguage() ? {...policy,subtitles:false,languages:'all'} : policy;
        return chrome.storage.local.set({biliBatchPolicy:saved});
    }
    function renderLanguages() {
        const all = ui('languages-all'), list = ui('language-list');
        const every = policy.languages === 'all';
        all.checked = every;
        all.indeterminate = !every && policy.languages.length > 0;
        const languages = new Set(languageNames.keys());
        if (!every) for (const code of policy.languages) languages.add(code);
        list.replaceChildren();
        for (const code of languages) {
            const label = el('label',null,'policy-flag'), box = el('input');
            box.type = 'checkbox'; box.value = code; box.checked = every || policy.languages.includes(code);
            label.append(box,el('span',languageLabel(code)));
            list.append(label);
        }
    }
    // The preview is opt-in. Only query one reference episode, even in large collections.
    async function loadLanguages() {
        const token = ++languageRevision, row = samples.get(ui('language-sample').value);
        if (!row) return;
        const {cid,aid,bvid,epId,part} = row;
        const status = ui('language-status');
        status.hidden = false; status.textContent = i18n.biliTrackLoading;
        ui('language-refresh').disabled = true;
        try {
            const tracks = await mediaCommand('subtitles',{request:{batchItem:{cid,aid,bvid,epId,part}}});
            if (token !== languageRevision) return;
            for (const t of tracks) languageNames.set(t.lang.toLowerCase(),t.title);
            status.hidden = !!tracks.length;
            status.textContent = tracks.length ? '' : i18n.biliTrackEmpty;
            renderLanguages();
            renderPolicy();
        } catch (error) {
            if (token === languageRevision) status.textContent = error.message;
        } finally {
            if (token === languageRevision) ui('language-refresh').disabled = false;
        }
    }
    function updateSamples() {
        const select = ui('language-sample');
        const previous = select.value, entries = document.createDocumentFragment();
        samples.clear();
        let first, playing;
        for (const g of catalog?.groups || []) for (const row of g.items) {
            if (row.invalid || samples.has(row.key)) continue;
            if (selected.has(row.key)) first ||= row.key;
            if (isCurrent(row)) playing ||= row.key;
            samples.set(row.key,row);
            entries.append(new Option(row.title,row.key));
        }
        if (!samples.size || previous && !samples.has(previous)) return closeLanguages();
        select.replaceChildren(entries);
        select.value = previous || first || playing || select.options[0].value;
        return true;
    }
    ui('choose-languages').onclick = () => {
        if (!ui('language-options').hidden) return closeLanguages();
        if (!updateSamples()) return;
        ui('language-options').hidden = false;
        ui('choose-languages').setAttribute('aria-expanded','true');
        renderLanguages();
        loadLanguages();
    };
    ui('language-sample').onchange = ui('language-refresh').onclick = loadLanguages;
    ui('languages-all').onchange = () => {
        policy.languages = ui('languages-all').checked ? 'all' : [];
        renderLanguages();
        savePolicy();
    };
    ui('language-list').onchange = () => {
        policy.languages = [...ui('language-list').querySelectorAll('input:checked')].map(box=>box.value);
        ui('languages-all').checked = false;
        ui('languages-all').indeterminate = !!policy.languages.length;
        savePolicy();
    };
    function languageLabel(code) {
        if (languageNames.has(code)) return languageNames.get(code);
        try {
            const lang = code.replace(/^ai-/,'');
            const label = new Intl.DisplayNames([document.documentElement.lang],{type:'language'}).of(lang);
            return lang === code ? label : label+' ('+i18n.mediaSubtitleAI+')';
        } catch { return code; }
    }
    function renderPolicy() {
        const labels = [];
        for (const [name,items] of Object.entries(options)) {
            const select = ui(name); select.value = policy[name];
            select.parentElement.hidden = policy.mode === 'ass' && name !== 'mode' ||
                policy.mode === 'audio' && ['quality','codec'].includes(name) || policy.mode === 'video' && name === 'audio';
            if (!select.parentElement.hidden && (name !== 'audio' || policy.mode === 'audio'))
                labels.push(items.find(([value])=>value === policy[name])?.[1]);
        }
        const full = policy.mode === 'full';
        ui('tracks').hidden = !full;
        ui('comments').checked = policy.comments;
        ui('subtitles').checked = policy.subtitles;
        const choose = ui('choose-languages');
        choose.hidden = !policy.subtitles;
        if ((!full || !policy.subtitles) && !ui('language-options').hidden) closeLanguages();
        const languages = policy.languages === 'all' ? i18n.batchAllLanguages :
            policy.languages.map(languageLabel).join(document.documentElement.lang.startsWith('zh') ? '、' : ', ') || i18n.batchChooseLanguages;
        choose.title = choose.textContent = languages;
        ui('language-required').hidden = !needsLanguage();
        if (full && (policy.comments || policy.subtitles)) {
            labels[0] = ['MKV',policy.comments && i18n.biliTrackComments,
                policy.subtitles && i18n.biliTrackSubtitles+' ('+languages+')'].filter(Boolean).join(' · ');
        }
        ui('subfolder').checked = policy.subfolder; ui('prefix').checked = policy.prefix;
        ui('folder').disabled = typeof showDirectoryPicker !== 'function';
        ui('default').hidden = !temporary;
        ui('formats').title = ui('formats').textContent = labels.join(' · ');
        const path = SnagFolders.batchPath(temporary ? '' : folderPath,catalog?.title,!!catalog && policy.subfolder);
        ui('destination').textContent = word('batchDestination',SnagFolders.displayPath(temporary?.name || folderRoot,path));
        ui('adjust').textContent = i18n[ui('policy').hidden ? 'batchAdjust' : 'batchCollapse'];
    }
    async function folderSettings() {
        const cfg = await SnagFolders.settings();
        folderRoot = cfg.mode === 'local' ? cfg.handle?.name || i18n.folderLocal : i18n.folderBrowser;
        folderPath = cfg.mode === 'browser' ? cfg.relative : '';
        renderPolicy();
    }
    const ready = chrome.storage.local.get('biliBatchPolicy').then(value => {
        policy = {...defaults,languages:'all',...value.biliBatchPolicy};
        if (policy.mode === 'mkv') { policy.mode = 'full'; policy.comments = true; }
        if (!Array.isArray(policy.languages) || !policy.languages.length) policy.languages = 'all';
        renderPolicy();
    });
    for (const [name,items] of Object.entries(options)) {
        ui(name).append(...items.map(([value,label])=>new Option(label,value)));
    }
    for (const name of Object.keys(defaults)) ui(name).onchange = async () => {
        await ready;
        policy[name] = ui(name).type === 'checkbox' ? ui(name).checked : ui(name).value;
        if (!policy.languages.length && (name === 'subtitles' || name === 'mode')) {
            policy.subtitles = false;
            policy.languages = 'all';
        }
        await savePolicy();
    };
    ui('entry').onclick = () => { open(source); ui('back').focus(); };
    ui('back').onclick = close;
    ui('new').onclick = () => source && !ui('entry').hidden ? open(source) : close();
    ui('refresh').onclick = () => open(opened,true);
    ui('search').oninput = () => { collapsedMatches.clear(); showFirstRow(); };
    ui('clear-search').onclick = clearSearch;
    ui('all').onclick = () => { matchingRows.forEach(row=>choose(row,true)); updateSelection(); };
    ui('invert').onclick = () => { matchingRows.forEach(row=>choose(row,!selected.has(row.key))); updateSelection(); };
    ui('clear').onclick = () => { anchor = null; selected.clear(); updateSelection(); };
    ui('from').onclick = () => { matchingRows.slice(matchingRows.findIndex(isCurrent)).forEach(row=>choose(row,true)); updateSelection(); };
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
        if (e.target === ui('search') && e.target.value) { note(); clearSearch(); }
        else if (!ui('policy').hidden) { ui('adjust').click(); ui('adjust').focus(); }
        else close();
    });
    ui('start').onclick = async () => {
        if (!selected.size || submitting || !catalog || needsLanguage()) return;
        submitting = true; renderRows();
        try {
            const unique = new Map();
            const owners = new Set(selected.values());
            const numberingGroups = owners.size === 1 ? catalog.groups.filter(g=>owners.has(g.key)) : catalog.groups;
            for (const g of numberingGroups) for (const [i,row] of g.items.entries()) {
                if (!unique.has(row.key)) {
                    const {parent,partTitle,...item} = row;
                    unique.set(row.key,{...item,index:owners.size === 1 ? i+1 : unique.size+1});
                }
            }
            const items = [...unique.values()].filter(row=>selected.has(row.key) && !row.invalid);
            const {languages,comments,subtitles,...settings} = policy;
            if (settings.mode === 'full' && (comments || subtitles))
                Object.assign(settings,{mode:'mkv',comments,subtitles:subtitles && languages});
            const request = {title:catalog.title,catalog:catalog.key,items,policy:settings,
                sourceUrl:sourcePageUrl,sourceIncognito:sourcePagePrivate};
            if (policy.mode !== 'ass' && batchCaptured && items.some(row=>row.cid === batchCaptured.cid)) request.captured = batchCaptured;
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

    function qualityLabel(q) {
        return options.quality.find(([id])=>Number(id) === Number(q))?.[1] ||
            ({126:'Dolby Vision',125:'HDR',122:'SDR+',74:'720P60',16:'360P'})[q] || 'QN '+q;
    }
    function jobsChanged() {
        if (bench.hidden) return;
        const stamp = JSON.stringify([...states()]);
        if (stamp !== statusKey) { statusKey = stamp; renderRows(); }
    }
    return {navigate,hint,publicData,playing,qualityLabel,jobsChanged};
})();
