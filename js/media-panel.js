'use strict';

let mediaJobs = [];
const mediaRevisions = new Map();
async function mediaCommand(op,params = {}) {
    const reply = await chrome.runtime.sendMessage({mediaTarget:'bridge',op,...params});
    if (!reply?.ok) throw new Error(i18n[reply?.error] || i18n.mediaUnavailable);
    return reply.value;
}
function receiveJobs(jobs) {
    mediaJobs = jobs || [];
    for (const job of mediaJobs) {
        const image=job.result?.image;
        if (job.tabId!==tabId || !image) continue;
        SidebarImages.measure(image.url,{...(image.type && {type:image.type}),size:job.result.size});
        if (job.sourceUrl && job.sourceUrl === sourcePageUrl) SidebarImages.measure(image.sourceUrl || image.url,
            {savedPage:job.sourceUrl,savedName:image.name,savedExt:job.result.ext});
    }
    scheduleRender();
    globalThis.BiliWorkbench?.jobsChanged();
}
function receiveMediaSnapshot(snapshot) {
    if (!snapshot || snapshot.revision <= (mediaRevisions.get(snapshot.instance) || 0)) return;
    mediaRevisions.set(snapshot.instance,snapshot.revision);
    receiveJobs(snapshot.jobs);
}
chrome.runtime.onMessage.addListener(msg => {
    if (msg.mediaTarget === 'sidebar') receiveMediaSnapshot(msg);
});
function mediaFile(track,group,page) {
    // Templates can prompt for input. Build the request here and evaluate
    // the filename once, when starting the job.
    const record = track.record;
    const headers = {...record.requestHeaders};
    const point = group.point, frame = frames.get(record.frameId ?? point?.frameId);
    let pageReferrerPolicy;
    if (record.fromPage && !headers.referer && group.info && SnagBili.route(page?.url)?.key === group.info.route &&
        (track.episodeCid === group.info.cid || SnagBili.representation(record.url)?.cid === group.info.cid)) headers.referer = new URL(page.url).origin + '/';
    if (record.fromPage && !headers.referer && frame?.url && frame.ready !== false && !record.fromSrcdoc &&
        (!record.documentId || record.documentId === frame.documentId) && !SnagBili.route(frame.url) && !SnagPlayer.youtubeId(frame.url)) {
        const referer = MediaSources.originReferrer(frame.url,record.url,frame.referrerPolicy);
        if (referer) {
            headers.referer = referer;
            pageReferrerPolicy = frame.referrerPolicy || 'strict-origin-when-cross-origin';
        }
    }
    const ext = SnagFormat.extension(record);
    const identity = group.biliId && SnagBili.representation(record.url)?.identity;
    const backups = identity ? [...new Set([...(group.point?.sources || []),...videoSources,...publicTracks]
        .filter(s => s.url !== record.url && SnagBili.representation(s.url)?.identity === identity).map(s => s.url))] : [];
    const playlist = isM3U8(record) ? 'hls' : isMPD(record) ? 'dash' : null;
    const nativePlaylist = playlist && frame && point?.kind === 'video' && point.loaded && !point.protectedMedia && !point.inactiveSlot &&
        !SnagBili.route(frame.url) && !SnagPlayer.youtubeId(frame.url) && resourceAddress(point.current) === resourceAddress(record.url);
    const linked = frame && (track.streamPlaylist || nativePlaylist) && sameStreamDocument(frame,record);
    const observedUrls = linked ? streamDownloadUrls(frame,recordsWithPageFiles().values(),transfers.values()) : undefined;
    const playbackHeight = linked && playlist === 'hls' && point?.loaded ? Math.min(point.width,point.height) || undefined : undefined;
    return {url:record.url,originalUrl:record.url,playlist,observedUrls,playbackHeight,quality:track.streamQuality,pageReferrerPolicy,
        backups,kind:track.kind,headers,size:playlist ? undefined : track.size || record.size,ext};
}
async function folderChoice(handle) {
    if (await SnagFolders.permission(handle,true)) return 'local';
    const dialog = document.getElementById('folder-fallback');
    if (dialog.open) return;
    dialog.returnValue = 'cancel';
    dialog.showModal();
    // The native close event can arrive after the next click. Finish the
    // choice as soon as the form or Escape dismisses this dialog.
    return new Promise(resolve => {
        const observer = new MutationObserver(() => {
            if (dialog.open) return;
            observer.disconnect();
            resolve(dialog.returnValue);
        });
        observer.observe(dialog,{attributes:true,attributeFilter:['open']});
    });
}
async function withDestination(batch,override,run,config) {
    config ||= await SnagFolders.settings();
    const saveAs = !batch && !!G.saveAs;
    const browser = {path:config.mode === 'browser' ? config.relative : '',saveAs};
    if (saveAs || !override && config.mode !== 'local') return run(browser);
    const handle = override || config.handle;
    const choice = await folderChoice(handle);
    if (choice === 'local') return SnagFolders.share(handle,ticket => run({ticket,saveAs:false}));
    if (choice === 'browser') return run(browser);
}
function attachmentItem(group) {
    const track = choice(group), record = track.record;
    const data = downloadData(track), file = mediaFile(track,group);
    const item = {id:'job-'+crypto.randomUUID(),key:track.key,title:data.downFileName || record.name || i18n.sideGenericFile,
        file:{...file,kind:'other',playlist:null,ext:file.ext || 'bin',attachment:isPageAttachment(group)}};
    if (!item.file.attachment) return item;
    const link = group.point?.linkFile;
    const declaredName = link?.downloadName || record.downloadName;
    const label = group.point?.title;
    const preferred = G.TitleName && data.downFileName || declaredName || (label !== link?.name && label);
    item.title = preferred || link?.name || record.name || i18n.sideGenericFile;
    item.file.ext = SnagFormat.attachmentExtension(link || {}) || SnagFormat.attachmentExtension(record) || SnagFormat.extension(link || record) || 'bin';
    item.file.useResponseName = !preferred;
    return item;
}
function startAttachmentBatch(groups,destination) {
    return mediaCommand('attachmentBatchStart',{request:{tabId,windowId,sourceUrl:sourcePageUrl,sourceIncognito:sourcePagePrivate,
        destination,saveAs:!!destination.saveAs,items:groups.map(attachmentItem)}});
}
function startAttachment(group,destination) {
    return destination ? startAttachmentBatch([group],destination) : withDestination(false,null,target=>startAttachmentBatch([group],target));
}
function imageRequest(group,versions) {
    const track = choice(group);
    const file = track.record.inline ? {url:track.record.url,inline:true,ext:SnagFormat.extension(track.record),kind:'image'} :
        {...mediaFile(track,group),imageVersions:versions || imageFiles(group)};
    const components = imageName(group,track,true).split('/');
    const title = components.pop();
    if (components.length) file.templateDirectory = components.join('/');
    if (!G.TitleName) file.imageNaming = SidebarImages.naming(group,track);
    return {key:track.key,title,file};
}
function imageBatchItems(images,numbered) {
    if (!numbered) return images.map(group=>imageRequest(group));
    const width = Math.max(3,String(images.length).length);
    return images.slice().sort((a,b) => SidebarImages.compare(a,b,'page')).map((group,index) => {
        const item = imageRequest(group);
        const prefix = String(index+1).padStart(width,'0') + ' - ';
        item.title = prefix + item.title;
        if (item.file.imageNaming) item.file.imageNaming.prefix = prefix;
        return item;
    });
}
async function retryImageBatch(id,keys) {
    const ticket = await mediaCommand('imageBatchFolder',{id,keys});
    if (ticket) {
        const answer = await folderChoice(await SnagFolders.takeTicket(ticket));
        if (!['browser','local'].includes(answer)) return false;
        return mediaCommand('imageBatchRetry',{id,keys,browserFallback:answer === 'browser'});
    }
    return mediaCommand('imageBatchRetry',{id,keys});
}
function usesSeparateAudio(group,track) {
    return group.kind === 'video' && (track.separate || group.biliId && !track.episodeCid);
}
function defaultAudioTrack(group) {
    return group.tracks.find(t => t.kind === 'audio' && t.defaultAudio) || group.tracks.find(t => t.kind === 'audio');
}
function danmakuAvailable(group) {
    const {info,point,biliId} = group;
    return group.kind === 'video' && !group.playerOnly && !group.rawSegment && !point?.live && !point?.ad &&
        !point?.protectedMedia && !info?.batchRestricted && /^[1-9]\d{0,18}$/.test(biliId) &&
        info?.cid === biliId && currentVideo?.cid === biliId && !!videoRoute && info.route === videoRoute.key;
}
const separateJob = job => job.clip || ['ass','srt','mkv'].includes(job.mode);
async function startMedia(group,mode = 'full',retryJob,destination,replacesFileId,clip = retryJob?.clip,extras = mode === 'mkv' && BiliTracks.selection(group)) {
    if (tierRequests.get(group.key)?.pending) return;
    const track = choice(group), id = tabId;
    const comments = mode === 'mkv';
    if (comments && retryJob) extras = retryJob.trackOptions;
    if (comments && (!danmakuAvailable(group) || extras?.cid !== group.biliId)) throw new Error(i18n.mediaDanmakuChanged);
    if (!destination) return withDestination(false,null,target => {
        if (clip || comments) {
            const current = groups.find(g => g.key === group.key);
            if (id !== tabId || !current || current.biliId !== group.biliId || choice(current)?.key !== track.key)
                throw new Error(comments ? i18n.mediaDanmakuChanged : i18n.mediaClipSourceChanged);
            return startMedia(current,mode,retryJob,target,replacesFileId,clip,extras);
        }
        return startMedia(group,mode,retryJob,target,replacesFileId,clip);
    });
    if (retryJob && (retryJob.tabId !== id || retryJob.key !== track.key || retryJob.mode !== mode)) return;
    const source = {sourceUrl:sourcePageUrl,sourceIncognito:sourcePagePrivate,replacesFileId};
    if (clip) {
        if (group.rawSegment || group.playerOnly || !['audio','video'].includes(group.kind)) throw new Error(i18n.mediaClipInvalid);
        source.duration = ClipPanel.duration(group,track);
        if (!MediaClip.valid(clip,source.duration)) throw new Error(i18n.mediaClipInvalid);
        source.clip = clip;
        if (usesSeparateAudio(group,track) || track.segments) source.clipPlayerClock = true;
        source.clipQuality = track.streamQuality || {codec:track.codec,height:track.shortEdge || track.segments?.height,fps:track.fps};
    }
    const submit = data => {
        const request = {...source,...data};
        return retryJob ? mediaCommand('retry',{id:retryJob.id,request}) : mediaCommand('start',{request});
    };
    if (comments) Object.assign(source,BiliTracks.data(group,extras));
    if (group.kind === 'image') {
        const versions = !track.record.inline && await eligibleImageFiles(group);
        const {file,key,title} = imageRequest(group,versions);
        return submit({tabId:id,windowId,key,title,mode,files:[file],saveAs:destination.saveAs,destination,imageBatch:destination.imageBatch});
    }
    if (track.segments) {
        return submit({tabId:id,windowId,key:track.key,title:title(group,track.record),mode,
            youtube:track.segments,files:[],saveAs:destination.saveAs,destination});
    }
    const split = usesSeparateAudio(group,track);
    const sound = split && defaultAudioTrack(group);
    if (split && !sound && mode !== 'video') {
        await rescan();
        if (id !== tabId) return;
        render();
        const updated = groups.find(g => g.key === group.key);
        if (updated?.tracks.some(t => t.kind === 'audio') && (!(clip || comments) || choice(updated)?.key === track.key))
            return startMedia(updated,mode,retryJob,destination,replacesFileId,clip,extras);
        say(i18n.mediaNoAudio); return;
    }
    const pair = group.kind === 'video' && !!sound && sound !== track;
    const tracks = pair && mode === 'audio' ? [sound] : pair && (mode === 'full' || mode === 'mkv') ? [track,sound] : [track];
    const page = comments ? await BiliTracks.verify(group) : group.biliId ? await chrome.tabs.get(id) : null;
    const files = tracks.map(t => mediaFile(t,group,page));
    // Only the job knows which signature failed. Supply the verified player's
    // candidate for this exact rendition alongside the card's own address.
    const refreshed = retryJob && clip && comments ? SnagBili.tracks(page.dash) : [];
    if (clip) for (const [i,t] of tracks.entries()) {
        const fresh = refreshed.find(s=>s.kind === t.kind && SnagBili.representation(s.url)?.identity === t.key);
        if (fresh) files[i].playerSource = {url:fresh.url,indexRange:fresh.indexRange,initRange:fresh.initRange};
        if (t.indexRange && t.initRange) {
            files[i].indexRange = t.indexRange;
            files[i].initRange = t.initRange;
        }
    }
    const data = downloadData(track,group);
    const name = G.TitleName && data.downFileName || title(group,track.record,data.downFileName);
    await submit({tabId:id,windowId,key:track.key,title:name,mode,files,saveAs:destination.saveAs,destination,imageBatch:destination.imageBatch});
}
function activeJob(job) { return ['queued','downloading','processing','saving'].includes(job.state); }
function mainDownloadMode(group,track) {
    if (BiliTracks.selection(group)) return 'mkv';
    if (group.kind === 'video' && !group.rawSegment && !track.separate && SnagFormat.xGifId(track.record.url)) return 'gif';
    return group.kind === 'audio' && (group.biliId || track.separate) ? 'audio' : 'full';
}
function progressLabel(job,compact = false) {
    const phase = transferLabel(job,compact);
    if (!job.clip || job.state !== 'downloading' || !job.clipStrategy) return phase;
    const strategy = {segments:i18n.mediaClipSegments,prefix:i18n.mediaClipPrefixDownload,full:i18n.mediaClipFullDownload}[job.clipStrategy];
    return [phase,strategy].join(' · ');
}
function transferLabel(job,compact) {
    if (job.state === 'queued') return i18n.mediaQueued;
    if (job.danmakuProgress) return [i18n.mediaDanmakuReading,job.danmakuProgress === '0' ? '' : job.danmakuProgress].join(' ').trim();
    if (job.state === 'processing' && job.mode === 'mkv') return i18n.mediaDanmakuMerging;
    if (job.state === 'processing' && job.mode === 'gif') return i18n.mediaConvertingGif;
    if (job.state === 'processing' && job.clip) return i18n.mediaClipProcessing;
    if (job.state === 'processing') return job.mode === 'full' ? i18n.mediaMerging : i18n.mediaExtracting;
    if (job.state === 'saving') return i18n.mediaSaving;
    if (job.state === 'done') return i18n.downloaded;
    if (job.state === 'failed') {
        const detail = job.sourceFailure;
        if (!detail?.stage) return i18n[job.error] || i18n.mediaSourceFailed;
        return [i18n[detail.stage],detail.status && 'HTTP ' + detail.status,detail.reason && i18n[detail.reason]].filter(Boolean).join(' · ');
    }
    if (job.segmentProgress != null) return (compact ? '' : i18n.mediaSegments+' ')+job.segmentProgress+'%';
    if (job.totalParts) {
        const percent = Math.floor(100*job.completedParts/job.totalParts);
        return compact ? job.completedParts+'/'+job.totalParts+' · '+percent+'%' :
            i18n('mediaPartProgress',[String(job.completedParts),String(job.totalParts),String(percent)]);
    }
    const amount = job.total ? Math.min(99,Math.floor(job.bytes / job.total * 100)) + '%' : bytes(job.bytes);
    return compact && amount ? amount : [i18n.sideDownloading,amount].filter(Boolean).join(' ');
}
async function retryFolderJob(id) {
    const ticket = await mediaCommand('retryFolder',{id});
    if (!ticket) return;
    const choice = await folderChoice(await SnagFolders.takeTicket(ticket));
    if (choice === 'local' || choice === 'browser') return mediaCommand('retry',{id,browserFallback:choice === 'browser'});
    return false;
}
function jobButton(box,label,icon) {
    let button;
    if (icon && box.closest('.resource-tools')) {
        button = $id('job-shortcut').content.firstElementChild.cloneNode(true);
        button.querySelector('use').setAttribute('href','img/interface.svg#'+icon);
        button.querySelector('span').textContent = button.title = label;
    } else button = el('button',label,'text-btn');
    box.append(button);
    return button;
}
function jobActions(box,job,retry) {
    const marker = job.clip ? MediaClip.marker(job.clip)+' ' : separateJob(job) ? job.mode.toUpperCase()+' · ' : '';
    const parts = [marker+progressLabel(job)];
    if (job.state === 'downloading' && job.totalParts) parts.push(bytes(job.bytes));
    const text = parts.filter(Boolean).join(' · '), active = activeJob(job);
    const continuing = active && box.firstElementChild && box.dataset.activeJob === job.id;
    const message = continuing ? box.firstElementChild : el('span',null,'job-message');
    if (message.title !== text) {
        message.title = text;
        if (job.state === 'downloading' && box.closest('.resource-tools')) {
            const compact = el('span',marker+progressLabel(job,true),'job-compact');
            compact.setAttribute('aria-hidden','true');
            message.replaceChildren(el('span',text,'job-full'),compact);
        } else message.textContent = text;
    }
    if (continuing) return;
    const restoreFocus = box.contains(document.activeElement);
    box.dataset.activeJob = active ? job.id : '';
    box.replaceChildren(message,' ');
    function action(label,run,icon) {
        const button = jobButton(box,label,icon);
        button.onclick = () => Promise.resolve(run()).catch(error => say(error.message));
    }
    if (job.state === 'failed') {
        if (job.bytes) {
            const until = new Date(job.expires).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
            box.append(document.createTextNode(i18n('mediaRetention',[bytes(job.bytes),until]) + ' '));
        }
        if (job.canRetry) action(i18n.retryDownload,job.error === 'mediaFolderAccess' ? () => retryFolderJob(job.id) :
            retry || (() => mediaCommand('retry',{id:job.id})));
        action(job.bytes ? i18n.mediaClear : i18n.close,() => mediaCommand('clear',{id:job.id}));
    } else action(i18n.mediaCancel,() => mediaCommand('cancel',{id:job.id}),'close');
    if (restoreFocus) (box.querySelector('button') || box.closest('.resource')?.querySelector('.download'))?.focus({preventScroll:true});
}
function cardJobs(track,group) {
    const cid = group?.kind === 'video' && group.biliId;
    const matching = mediaJobs.filter(j => j.tabId === tabId && (j.key === track.key ||
        cid && (j.key === 'ass:'+cid || typeof j.key === 'string' && j.key.startsWith('srt:'+cid+':'))));
    const whole = matching.filter(j => !separateJob(j));
    const latest = whole.findLast(activeJob) || whole.at(-1);
    return matching.filter(j => separateJob(j) ? activeJob(j) || j.state === 'failed' &&
        (j.clip || j === matching.findLast(other=>other.key === j.key && other.mode === j.mode && !other.clip)) : j === latest && j.state !== 'done');
}
function cardJobActions(status,jobs,row) {
    function render(box,job) {
        jobActions(box,job,() => job.attachment || ['ass','srt'].includes(job.mode) ? mediaCommand('retry',{id:job.id}) : startMedia(row.group,job.mode,job));
    }
    if (!jobs.some(separateJob)) {
        delete status.dataset.clips;
        render(status,jobs[0]);
        return;
    }
    status.dataset.clips = '';
    delete status.dataset.activeJob;
    const ids = new Set(jobs.map(j => j.id));
    const restoreFocus = status.contains(document.activeElement);
    for (const child of [...status.childNodes]) if (!ids.has(child.dataset?.jobId)) child.remove();
    for (const job of jobs) {
        let box = [...status.children].find(child => child.dataset.jobId === job.id);
        if (!box) {
            box = el('div',null,'clip-job-state');
            box.dataset.jobId = job.id;
            status.append(box);
        }
        box.dataset.state = job.state;
        render(box,job);
    }
    if (restoreFocus && !status.contains(document.activeElement)) status.querySelector('button')?.focus({preventScroll:true});
}
function attachDownloadModes(row) {
    const menu = row.node.querySelector('.download-modes');
    const toggle = menu.querySelector('summary');
    toggle.title = i18n.mediaChoose;
    toggle.setAttribute('aria-label',i18n.mediaChoose);
    for (const entry of menu.querySelectorAll('[data-mode]')) {
        if (entry.dataset.mode === 'audio') entry.textContent = i18n.mediaAudioOnly;
        entry.onclick = () => { menu.open = false; startMedia(row.group,entry.dataset.mode).catch(error => say(error.message)); };
    }
    menu.querySelector('.open-clip').onclick = () => { menu.open = false; ClipPanel.open(row); };
    menu.addEventListener('toggle',() => {
        if (!menu.open) return;
        const button = toggle.getBoundingClientRect();
        const height = menu.querySelector('.menu').offsetHeight;
        menu.classList.toggle('open-above',button.bottom + height > innerHeight && button.top >= height);
        ClipPanel.inspect(row);
    });
    menu.addEventListener('keydown',e => {
        if (e.key === 'Escape') { menu.open = false; toggle.focus(); }
    });
    menu.addEventListener('focusout',e => { if (!menu.contains(e.relatedTarget)) menu.open = false; });
}
document.addEventListener('click',e => {
    for (const menu of document.querySelectorAll('.download-modes[open]')) if (!menu.contains(e.target)) menu.open = false;
});
