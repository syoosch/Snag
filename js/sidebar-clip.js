'use strict';

const ClipPanel = (() => {
    const dialog = document.getElementById('clip-dialog');
    const control = name => document.getElementById('clip-'+name);
    const inspected = new WeakMap();
    let session;
    const picker = BiliTracks.makePicker('clip',invalid=>{
        if (!session || !dialog.open) return;
        session.needsLanguage = invalid;
        validate(session.touched);
    });

    function playlist(track) { return isM3U8(track.record) || isMPD(track.record); }
    function frameOf(group,track) { return frames.get(group.point?.frameId ?? track.record.frameId); }
    function manifestUrl(track) { return track.streamQuality?.url || track.record.url; }
    function duration(group,track) {
        return [track.duration,inspected.get(frameOf(group,track))?.get(manifestUrl(track))?.duration,
            track.segments?.duration,group.info?.duration,group.point?.duration]
            .find(n=>Number.isFinite(n) && n>0);
    }
    function available(group,track) {
        if (!['video','audio'].includes(group.kind) || !track || group.playerOnly || group.rawSegment ||
            track.record.liveStream || group.point?.live || group.point?.objectStream || group.point?.ad || group.point?.protectedMedia) return false;
        if (playlist(track)) {
            const frame = frameOf(group,track), url = manifestUrl(track);
            const probe = inspected.get(frame)?.get(url), entry = frame?.streamLists?.get(url);
            if (probe?.unavailable || entry?.unsupported) return false;
            return !!(probe?.vod || entry?.list?.streamLeaf || entry?.list && isMPD(track.record) || track.duration);
        }
        // A finite media file can be served without Content-Length or an associated player.
        return true;
    }
    // Send a one-shot request to the same content-script port which identified this media element.
    function readFrame(frame,message) {
        const request = crypto.randomUUID(), port = frame.port;
        return new Promise(resolve=>{
            const finish = result=>{
                clearTimeout(timer);
                port.onMessage.removeListener(receive);
                port.onDisconnect.removeListener(disconnect);
                resolve(result);
            };
            const receive = result=>{ if (result.request===request) finish(result); };
            const disconnect = ()=>finish(null);
            const timer = setTimeout(disconnect,5500);
            port.onMessage.addListener(receive);
            port.onDisconnect.addListener(disconnect);
            try { port.postMessage({...message,request}); } catch { disconnect(); }
        });
    }
    async function inspect(row) {
        const group = row.group, track = choice(group);
        if (!track || !playlist(track) || group.point?.live || group.rawSegment) return;
        const frame = frameOf(group,track), url = manifestUrl(track);
        if (!frame?.ready || !sameStreamDocument(frame,track.record) || available(group,track) ||
            frame.streamLists?.get(url)?.unsupported) return;
        let cache = inspected.get(frame);
        if (!cache) inspected.set(frame,cache=new Map());
        if (cache.has(url) && !(cache.get(url).retryAt <= Date.now())) return;
        cache.set(url,{});
        try {
            const dash = isMPD(track.record);
            let address = url;
            for (let depth=0; depth<=4; depth++) {
                let list = frame.streamLists?.get(address)?.list;
                if (!list) {
                    const result = await readFrame(frame,{type:'inspectPlaylist',url:address,documentStart:frame.documentStart});
                    if (!result?.text) {
                        // Retry transient network errors next time the menu is opened.
                        cache.set(url,{retryAt:Date.now()+5000});
                        return;
                    }
                    list = MediaSources.playlistReferences(result.text,address,dash ? 'dash' : 'hls');
                }
                if (dash || list.streamLeaf) {
                    cache.set(url,{vod:true,duration:list.duration});
                    break;
                }
                const variant = [...list.variants].sort((a,b)=>b.bandwidth-a.bandwidth)[0];
                if (!variant?.url) break;
                address = variant.url;
            }
        } catch { cache.set(url,{unavailable:true}); }
        scheduleRender();
    }
    function liveGroup() {
        if (!session || session.generation!==generation || !session.row.node.isConnected) return;
        const group = session.row.group;
        if (group.key===session.groupKey && group.biliId===session.cid && choice(group)?.key===session.trackKey &&
            available(group,choice(group)) && (!session.withTracks || danmakuAvailable(group))) return group;
    }
    function validate(show = true) {
        const group = liveGroup();
        const result = group ? MediaClip.range(control('start').value,control('end').value,duration(group,choice(group))) :
            {error:'mediaClipSourceChanged'};
        const error = control('error');
        error.textContent = show && result.error ? i18n(result.error) : '';
        error.hidden = !error.textContent;
        for (const side of ['start','end']) control(side).setAttribute('aria-invalid',String(show && result.field===side));
        const withTracks = session?.withTracks && control('mode').value==='full';
        control('tracks').hidden = !withTracks;
        control('format').hidden = !(control('comments').checked || control('subtitles').checked);
        control('save').disabled = !result.clip || !!(withTracks && session.needsLanguage);
        return control('save').disabled ? null : result.clip;
    }
    function open(row) {
        const group = row.group, track = choice(group);
        if (dialog.open || !available(group,track)) return;
        const seconds = duration(group,track);
        const total = seconds && MediaClip.clock(Math.floor(seconds*1000)/1000);
        const video = group.kind==='video';
        const gif = mainDownloadMode(group,track) === 'gif';
        const missingAudio = gif || usesSeparateAudio(group,track) && !defaultAudioTrack(group);
        session = {row,generation,groupKey:group.key,trackKey:track.key,cid:group.biliId,touched:false,
            withTracks:danmakuAvailable(group) && !playlist(track) && !track.segments && !missingAudio};
        control('source').textContent = [title(group,track.record),track.label,total].filter(Boolean).join(' · ');
        control('start').value=''; control('end').value='';
        control('end').placeholder = total || i18n.mediaClipToEnd;
        const mode = control('mode');
        mode.querySelector('[value="full"]').disabled = !!missingAudio;
        mode.querySelector('[value="audio"]').disabled = !!missingAudio;
        mode.value = video ? missingAudio ? 'video' : 'full' : 'audio';
        control('mode-label').hidden = !video || gif;
        const point = group.point, frame = frameOf(group,track);
        const linked = point?.player && point.loaded && frame?.ready && frame.serial===point.serial;
        for (const button of dialog.querySelectorAll('.clip-current')) {
            button.hidden = !linked;
            button.setAttribute('aria-label',i18n(button.dataset.field==='start' ? 'mediaClipStartCurrent' : 'mediaClipEndCurrent'));
        }
        if (session.withTracks) picker.begin(row);
        validate(false);
        dialog.showModal();
    }
    for (const button of dialog.querySelectorAll('.clip-current')) button.onclick = async ()=>{
        const opening = session, group = liveGroup(), point = group?.point;
        const frame = point && frames.get(point.frameId);
        const reply = frame && frame.serial===point.serial ?
            await readFrame(frame,{type:'clipTime',id:point.id,kind:point.kind,current:point.current,page:point.page}) : null;
        if (!dialog.open || session!==opening) return;
        if (!liveGroup() || !Number.isFinite(reply?.time)) {
            control('error').textContent = i18n.mediaClipTimeUnavailable;
            control('error').hidden = false;
            return;
        }
        control(button.dataset.field).value = MediaClip.clock(Math.floor(reply.time*1000)/1000);
        session.touched = true;
        validate();
    };
    control('form').oninput = event=>{
        if (event.target.matches('.clip-fields input')) session.touched = true;
        validate(session.touched);
    };
    control('mode').onchange = ()=>validate(session.touched);
    control('cancel').onclick = ()=>dialog.close();
    control('form').onsubmit = event=>{
        event.preventDefault();
        const clip=validate(), group=liveGroup(), mode=control('mode').value;
        if (!clip || !group) return;
        const extras = !control('tracks').hidden && picker.options();
        dialog.close();
        startMedia(group,extras ? 'mkv' : mode,null,undefined,undefined,clip,extras).catch(error=>say(error.message));
    };
    dialog.addEventListener('close',()=>{
        if (dialog.open) return;
        const toggle = session?.row.node.querySelector('.download-modes summary');
        picker.close();
        session = null;
        const active = document.activeElement;
        if (toggle?.isConnected && !document.querySelector('dialog[open]') &&
            (active===document.body || !active || dialog.contains(active) || toggle.closest('.download-modes').contains(active)))
            toggle.focus({preventScroll:true});
    });
    function closeBili(row) {
        if (dialog.open && session?.withTracks && (!row || session.row===row)) dialog.close();
    }
    return {available,duration,open,inspect,closeBili};
})();
