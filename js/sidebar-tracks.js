'use strict';

// Choices belong to one playing part. Keep draft changes separate from the
// applied selection so Esc and individual subtitle downloads have no side effects.
const BiliTracks = (() => {
    const ui = id => document.getElementById('tracks-'+id);
    const dialog = ui('dialog'), comments = ui('comments'), subtitles = ui('subtitles'), languages = ui('languages');
    const selectAll = ui('all'), saveAss = ui('ass');
    let applied, session, revision = 0;
    function source(group) {
        const {id,aid,cid,episodeId} = group.info;
        return {cid,aid:aid || /^av(\d+)$/i.exec(id)?.[1],bvid:/^BV/i.test(id) ? id : undefined,epId:episodeId};
    }
    function selection(group) {
        return applied && applied.cid === group.biliId && danmakuAvailable(group) ? applied : null;
    }
    function matches(group,options) {
        const chosen = selection(group);
        return !!chosen && chosen.cid === options?.cid && chosen.comments === options.comments &&
            chosen.tracks.length === options.tracks.length && chosen.tracks.every((t,i)=>t.id === options.tracks[i].id);
    }
    function data(group,options) {
        const info = source(group);
        const result = {};
        if (options.comments) result.danmaku = {cid:info.cid,aid:info.aid,duration:ClipPanel.duration(group,choice(group)),
            width:group.point?.width,height:group.point?.height};
        if (options.tracks?.length) result.subtitles = {...info,ids:options.tracks.map(t=>t.id)};
        return result;
    }
    function reset() {
        applied = null;
        if (dialog.open) dialog.close();
        session = null;
    }
    function current(s) {
        const group = s.row.group;
        return s.epoch === generation && s.cid === group.biliId && s.row.node.isConnected && danmakuAvailable(group) && group;
    }
    // Autoplay can reuse the URL and video element before the next metadata event.
    async function verify(group) {
        const route = videoRoute, id = tabId, epoch = generation;
        const changed = () => new Error(i18n.mediaDanmakuChanged);
        if (!group || !danmakuAvailable(group)) throw changed();
        const live = await readBiliPlayer(id,route,group.biliId);
        if (epoch !== generation || id !== tabId || !danmakuAvailable(group)) throw changed();
        const active = live?.episode?.active;
        if (!live || SnagBili.route(live.page)?.key !== route.key || live.conflictingCid || live.batchRestricted ||
            live.liveCid && String(live.liveCid) !== group.biliId ||
            route.list && listSelectionChanged(route,live,group.info) ||
            active?.epId && String(active.epId) !== group.info.episodeId) {
            clearVideoPart();
            resolveVideo(true);
            throw changed();
        }
        return {url:live.page};
    }
    function detach(row) {
        if (session?.row === row && dialog.open) dialog.close();
    }
    function update(row,changing) {
        if (session?.row === row && !current(session)) reset();
        if (!danmakuAvailable(row.group)) {
            row.trackButton?.remove();
            row.trackButton = null;
            return;
        }
        if (!row.trackButton) {
            const control = document.getElementById('bili-tracks-button').content.firstElementChild.cloneNode(true);
            control.querySelector('span').textContent = i18n.biliTrackOptions;
            control.onclick = ()=>open(row);
            row.node.querySelector('.split-download').after(control);
            row.trackButton = control;
        }
        const button = row.trackButton;
        button.disabled = changing;
        const selected = selection(row.group);
        const details = selected && [selected.comments && i18n.biliTrackComments,...selected.tracks.map(t=>t.title)].filter(Boolean);
        button.toggleAttribute('data-active',!!selected);
        button.title = [i18n.biliTrackOptions,...(details || [])].join(' · ');
        button.setAttribute('aria-label',button.title);
    }
    function notice(message) {
        ui('notice').hidden = !message;
        ui('notice').textContent = message || '';
    }
    function selectedTracks() {
        return subtitles.checked ? [...languages.querySelectorAll('input:checked')].map(node=>session.tracks.get(node.value)) : [];
    }
    function validate() {
        const total = languages.childElementCount;
        const selected = languages.querySelectorAll('input:checked').length;
        selectAll.closest('label').hidden = total < 2;
        selectAll.checked = total > 0 && selected === total;
        selectAll.indeterminate = selected > 0 && selected < total;
        const none = subtitles.checked && !selected;
        ui('apply').disabled = none;
        if (!languages.hidden) notice(none ? i18n.biliTrackChoose : '');
    }
    function draw(tracks,preferred) {
        session.tracks = new Map(tracks.map(t=>[t.id,t]));
        const first = tracks.find(t=>/^zh\b/i.test(t.lang)) || tracks.find(t=>/^ai-zh\b/i.test(t.lang)) || tracks[0];
        const ids = preferred ? preferred.map(t=>t.id) : [first.id];
        for (const track of tracks) {
            const line = el('div'), label = el('label'), box = el('input');
            box.type = 'checkbox'; box.value = track.id; box.checked = ids.includes(track.id);
            box.onchange = validate;
            label.append(box,el('span',track.title));
            const save = el('button',null,'text-btn track-save');
            save.type = 'button';
            save.title = i18n.biliTrackSrt;
            save.setAttribute('aria-label',save.title+' · '+track.title);
            save.append(saveAss.querySelector('.ui-icon').cloneNode(true),'SRT');
            save.onclick = ()=>standalone(track);
            line.append(label,save);
            languages.append(line);
        }
        languages.hidden = false;
        validate();
    }
    async function lookup(preferred) {
        const s = session, token = ++revision;
        languages.hidden = true; languages.replaceChildren();
        ui('refresh').hidden = true;
        notice(); validate();
        if (!subtitles.checked) return;
        notice(i18n.biliTrackLoading);
        try {
            await verify(current(s));
            if (token !== revision || s !== session || !dialog.open || !current(s)) return;
            const tracks = await mediaCommand('subtitles',{request:source(s.row.group)});
            if (token !== revision || s !== session || !dialog.open || !current(s)) return;
            if (tracks.length) draw(tracks,preferred);
            else notice(i18n.biliTrackEmpty);
        } catch (error) {
            if (error.message === i18n.mediaDanmakuChanged && s.epoch === generation) say(error.message);
            if (token !== revision || s !== session || !dialog.open) return;
            notice(error.message);
        }
        ui('refresh').hidden = false;
        if (languages.hidden) {
            subtitles.checked = false;
            validate();
        }
    }
    function open(row) {
        const group = row.group;
        if (dialog.open || !danmakuAvailable(group)) return;
        session = {row,epoch:generation,cid:group.biliId};
        const chosen = selection(group);
        ui('title').textContent = title(group,choice(group).record);
        comments.checked = !!chosen?.comments;
        subtitles.checked = !!chosen?.tracks.length;
        dialog.showModal();
        lookup(chosen?.tracks);
    }
    async function standalone(track) {
        const s = session;
        dialog.close();
        try {
            await withDestination(false,null,async destination=>{
                await verify(current(s));
                const group = current(s);
                if (!group) throw new Error(i18n.mediaDanmakuChanged);
                const selected = choice(group), record = downloadData(selected);
                const name = G.TitleName && record.downFileName || title(group,selected.record,record.downFileName);
                const mode = track ? 'srt' : 'ass';
                const key = mode+':'+group.biliId+(track ? ':'+track.id : '');
                const extra = data(group,track ? {tracks:[track]} : {comments:true});
                return mediaCommand('start',{request:{key,mode,title:name,tabId,windowId,files:[],...extra,destination,
                    saveAs:destination.saveAs,sourceUrl:sourcePageUrl,sourceIncognito:sourcePagePrivate}});
            });
        } catch (error) { say(error.message); }
    }
    subtitles.onchange = ()=>lookup();
    selectAll.onchange = ()=>{
        for (const box of languages.querySelectorAll('input')) box.checked = selectAll.checked;
        validate();
    };
    ui('refresh').onclick = ()=>{
        const choices = languages.hidden ? undefined : selectedTracks();
        subtitles.checked = true;
        lookup(choices);
    };
    saveAss.setAttribute('aria-label',i18n.mediaDanmakuOnly+' (ASS)');
    saveAss.onclick = ()=>standalone();
    ui('cancel').onclick = ()=>dialog.close();
    ui('form').onsubmit = event=>{
        event.preventDefault();
        if (!session || !current(session)) { reset(); say(i18n.mediaDanmakuChanged); return; }
        if (ui('apply').disabled) return;
        const tracks = selectedTracks();
        applied = comments.checked || tracks.length ? {cid:session.cid,comments:comments.checked,tracks} : null;
        dialog.close();
        render();
    };
    dialog.onclose = ()=>{
        if (dialog.open) return;
        const button = session?.row.node.querySelector('.track-options');
        session = null;
        languages.replaceChildren();
        if (button?.isConnected && !document.querySelector('dialog[open]')) button.focus({preventScroll:true});
    };
    return {update,selection,data,reset,verify,detach,matches};
})();
