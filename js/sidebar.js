"use strict";

const $id = id => document.getElementById(id);
const types = { video:"video", image:"sideImages", audio:"audio", other:"sideFiles", all:"sideAll" };
const filterButtons = new Map();
const records = new Map(), frames = new Map(), rows = new Map();
const transfers = new Map();
const srcdocFrames = new Map();
const selections = new Set(), choices = new Map(), downloads = new Map(), outcomes = new Map();
const fixedTab = Number(new URLSearchParams(location.search).get("tabId")) || null;
let tabId, windowId, generation = 0, connectionId = 0, tabQuery = 0;
let sourcePageUrl = "", sourcePagePrivate = false;
let filter = "video", picked = null, picking = false, multi = false, limit = 45;
let imageGrid = true;
let directPick = null;
let enabled = true, blocked = false, loading = true, availableTab = false;
let groups = [], visible = [], renderTimer;
let scanLabel = "sideRescan", scanTimer;
let videoRoute, currentVideo, videoLookup, lookupAbort, watchId;
let videoSources = [];
let batchCaptured, batchRoute;
let publicTracks = [], publicTracksAt = 0, publicLookup;
document.documentElement.lang = chrome.i18n.getUILanguage();

function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
}
function say(message = "") { $id("status").textContent = message; }
function scheduleRender() {
    if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = null; render(); }, 50);
}
function addRecord(record) {
    if (!record || blocked || record.tabId !== tabId) return;
    const url = resourceAddress(record.url);
    if (!url) return;
    const key = (record.frameId ?? "?") + ":" + url;
    if ((records.get(key)?.getTime || 0) <= (record.getTime || 0)) records.set(key, record);
}
function choice(group) {
    if (group.kind === "image") return group.tracks[0];
    const tracks = group.tracks.filter(track => track.kind === group.kind);
    const pinned = choices.get(group.key), current = resourceAddress(group.point?.current);
    const exact = tracks.find(track => track.key === pinned) || tracks.find(track => track.key === group.info?.playingKey) ||
        (current && tracks.find(track => !track.streamQuality && resourceAddress(track.record.url) === current));
    if (exact) return exact;
    const variants = tracks.filter(track => track.streamQuality);
    if (variants.length) {
        const height = Math.min(group.point?.width,group.point?.height);
        const playing = variants.filter(track => height > 0 && track.streamQuality.height === height);
        const options = playing.length ? playing : variants;
        options.sort((a,b) => Number(!!b.streamObserved)-Number(!!a.streamObserved) ||
            (b.observedAt || 0)-(a.observedAt || 0) || (b.record.getTime || 0)-(a.record.getTime || 0) || (b.bandwidth || 0)-(a.bandwidth || 0));
        return options[0];
    }
    // The user's chosen YouTube quality can be known before the first HD frame arrives.
    if (group.point?.youtubeId && tracks.some(track => track.segments)) {
        const requested = SnagPlayer.quality(group.point.qualitySetting);
        const match = requested && tracks.find(track => fileQuality(group,track) === requested);
        if (match) return match;
    }
    const playing = group.kind === "video" && SnagPlayer.playbackQuality(group.point);
    const currentTier = group.kind === "video" && group.info?.playingQuality;
    if (currentTier) {
        const matching = tracks.find(track => track.qualityId === currentTier);
        if (matching) return matching;
    }
    if (playing) {
        const candidates = tracks.map(track => ({track,quality:fileQuality(group,track)})).filter(item => item.quality);
        const same = candidates.find(item => item.quality === playing);
        if (same) return same.track;
        const lines = parseInt(playing,10);
        const distance = item => Math.abs(parseInt(item.quality,10) - lines);
        const nearest = candidates.sort((a,b) => distance(a) - distance(b) || parseInt(a.quality,10) - parseInt(b.quality,10))[0];
        if (nearest) return nearest.track;
    }
    if (tracks.length > 1 && tracks.every(track => track.streamPlaylist))
        return tracks.reduce((a,b) => (a.record.getTime || 0) > (b.record.getTime || 0) ? a : b);
    return tracks[0] || group.tracks[0];
}
function imageName(group,track,forSave = false) {
    const {record,image} = track;
    const naming = SidebarImages.naming(group,track);
    const format = image?.savedExt ? {ext:image.savedExt,type:'image/'+image.savedExt} :
        {ext:image?.format || record.ext,type:image?.type || record.responseType || record.type};
    const name = image?.savedName !== undefined
        ? image.savedName || SnagImageSources.filename({...naming,...format})
        : SnagImageSources.filename({...naming,...format,url:record.url,serverName:record.imageResponseName});
    // A template may ask for user input. Only evaluate that template on an explicit save.
    if (G.TitleName && (forSave || !/\|\s*prompt\b/i.test(G.downFileName))) {
        const ext = SnagFormat.extension({name}) || record.ext;
        const template = templates(G.downFileName,{...record,ext,parsing:false});
        if (template) {
            const parts = filterFileName(template.replace(/\.+$/,'')).split('/');
            const leaf = SnagImageSources.filename({type:ext ? 'image/'+ext : format.type,ext,serverName:parts.pop(),fallback:name});
            return forSave ? SnagFolders.relative([...parts,leaf].join('/')) : leaf;
        }
    }
    return name;
}
function title(group, record, fileName = record.name) {
    if (group.kind === 'image' && group.tracks?.length) return imageName(group,group.tracks[0]);
    if (group.point?.ad) return i18n.sideAdvertisement;
    if (group.info?.title) return group.info.title;
    const gif = group.kind === 'video' && SnagFormat.xGifId(record.url);
    if (gif) return (group.point?.xPost || 'X_GIF')+'_'+gif;
    if (group.point?.title) return group.point.title;
    if (group.biliId) return i18n(types[group.kind]) + " · " + group.biliId;
    const pageTitle = record.title?.trim();
    if (group.kind === "video" && group.point?.kind === "video" && pageTitle && pageTitle !== "NULL" &&
        (isM3U8(record) || isMPD(record) || !groups.some(g => g.kind === "video" && !g.playerOnly &&
            g.point?.kind === "video" && !g.point.ad && g.point.key !== group.point.key))) return pageTitle;
    return fileName || record.title || i18n(types[group.kind]);
}
function stopPicker() {
    if (!picking) return;
    picking = false;
    for (const frame of frames.values()) { frame.inlineData=null; frame.port.postMessage({ type:"pick", active:false }); }
}
function selectFilter(kind) {
    if (kind === 'other' && filter === kind && multi && !picked && !picking) return;
    stopPicker();
    filter = kind;
    picked = null;
    directPick = null;
    selections.clear();
    if (kind === 'other') {
        for (const group of groups) if (isPageAttachment(group)) selections.add(group.key);
    }
    multi = selections.size > 0;
    limit = 45;
    say();
    render();
}

async function acceptPageFiles(frameId, state, files) {
    if (!Array.isArray(files) || frames.get(frameId) !== state) return false;
    const revision = ++state.fileRevision;
    const accepted = await chrome.runtime.sendMessage({ Message:"sidebarPageFiles", tabId, files });
    if (!Array.isArray(accepted) || frames.get(frameId) !== state || state.fileRevision !== revision) return false;
    state.files = accepted.map(file => ({ ...file, frameId, documentId:state.documentId }));
    scheduleRender();
    return true;
}

// Keep the live player's discoveries independent of a user's full page scan.
// A slow reply for the ad or a previous document must never replace the new program.
async function syncPlayerFiles(id, state, force = false) {
    if (!enabled || blocked) return;
    const loadedMedia = state.items.filter(item => item.loaded && !item.protectedMedia && ["video","audio"].includes(item.kind));
    const files = new Map((state.playlists || []).map(file => [file.url,file]));
    for (const {linkFile} of state.items) {
        if (linkFile && !files.has(linkFile.url)) files.set(linkFile.url,linkFile);
    }
    for (const item of loadedMedia) {
        if (/^https?:\/\//i.test(item.current)) files.set(item.current,{...files.get(item.current),url:item.current,kind:item.kind});
        for (const source of item.sources) {
            if (source.htmlSource) files.set(source.url,{url:source.url,kind:item.kind,type:source.type || files.get(source.url)?.type});
        }
    }
    const watch = loadedMedia.find(item => item.youtubeId && !item.ad);
    const identity = JSON.stringify([watch?.id,watch?.youtubeId,watch?.current,watch?.duration,watch?.width,watch?.height,state.watchRevision]);
    const key = JSON.stringify([identity,[...files.values()]]);
    if (!force && state.playerKey === key) return;
    const revision = state.playerRevision = (state.playerRevision || 0) + 1;
    state.playerKey = key;
    const current = () => frames.get(state.frameId) === state && state.playerRevision === revision && enabled && !blocked;
    const previous = state.watch;
    if (previous?.identity !== identity) state.watch = null;
    state.playerFiles = (state.playerFiles || []).filter(file => files.has(file.url) || state.watch?.sources.some(s => s.url === file.url));
    let sources = [], qualities = [], segments = false, manifests = [], representations = [];
    if (watch) {
        if (!force && previous?.identity === identity) ({sources,qualities,segments,manifests,representations} = previous);
        else {
            const target = state.documentId ? {tabId:id,documentIds:[state.documentId]} : {tabId:id,frameIds:[state.frameId]};
            const [reply] = await chrome.scripting.executeScript({target,world:"MAIN",func:SnagPlayer.readYouTubeFormats,args:[watch.youtubeId]}).catch(() => []);
            if (!current()) return;
            sources = SnagPlayer.directSources(reply?.result?.files);
            qualities = [...new Set((reply?.result?.qualities || []).map(item => SnagPlayer.quality(item.label,item.height,item.fps)).filter(Boolean))];
            segments = reply?.result?.segments === true;
            manifests = reply?.result?.manifests || [];
            representations = (reply?.result?.representations || []).map(f => ({...f,
                label:SnagPlayer.quality(f.label,f.height,f.fps),codec:SnagFormat.codec(f.codecs)}));
        }
        for (const source of sources) files.set(source.url,source);
    }
    const accepted = files.size ? await chrome.runtime.sendMessage({Message:"sidebarPageFiles",tabId:id,files:[...files.values()]}) : [];
    if (!current() || !Array.isArray(accepted)) return;
    state.playerFiles = accepted.map(file => ({...file,frameId:state.frameId,documentId:state.documentId}));
    const allowed = new Set(accepted.map(file => file.url));
    state.watch = watch ? {identity,id:watch.id,videoId:watch.youtubeId,qualities,segments,manifests,representations,sources:sources.filter(source => allowed.has(source.url))} : null;
    syncManifestVariants(state,force);
    scheduleRender();
}

function syncManifestVariants(state,force) {
    const watch = state.watch;
    const key = watch?.segments && watch.manifests.length ? JSON.stringify([watch.videoId,watch.manifests]) : '';
    const prior = state.manifestCache;
    if (prior?.key === key && !(force && prior.failed)) { watch.manifestVariants = prior.variants; return; }
    prior?.controller.abort();
    state.manifestCache = null;
    if (!key) return;
    const controller = new AbortController();
    const cache = state.manifestCache = {key,controller,variants:[]};
    const timeout = setTimeout(()=>controller.abort(),7000);
    Promise.allSettled(watch.manifests.map(async source => {
        const list = await SnagPlayer.manifestVariants(source,controller.signal);
        return list.map(v=>({...v,label:SnagPlayer.quality('',v.height,v.fps),source}));
    })).then(results => {
        if (state.manifestCache !== cache || frames.get(state.frameId) !== state || !state.watch) return;
        cache.variants = results.flatMap(r=>r.status === 'fulfilled' ? r.value : []);
        cache.failed = !cache.variants.length;
        state.watch.manifestVariants = cache.variants;
        scheduleRender();
    }).finally(()=>clearTimeout(timeout));
}
function recordsWithPageFiles() {
    if (![...frames.values()].some(frame => frame.files?.length || frame.playerFiles?.length)) return records;
    const combined = new Map(records);
    const seen = new Set([...records.values()].map(record => resourceAddress(record.url)));
    for (const [frameId, frame] of frames) {
        for (const file of [...(frame.playerFiles || []),...(frame.files || [])]) {
            const url = resourceAddress(file.url);
            if (!url) continue;
            if (seen.has(url)) {
                // The background de-duplicates across frames. Keep this frame's independent observation of a playlist.
                const previous = combined.get(frameId + ":" + url);
                if (!(isM3U8(file) || isMPD(file)) || previous && (!previous.documentId || previous.documentId === frame.documentId)) continue;
            }
            seen.add(url);
            combined.set(frameId + ":" + url, file);
        }
    }
    return combined;
}

async function readBiliPlayer(id,route,cid) {
    const [reply] = await chrome.scripting.executeScript({target:{tabId:id,frameIds:[0]},world:"MAIN",
        func:SnagBili.readPlayer,args:[route,cid || null,SnagBili.fallbackSelector]}).catch(() => []);
    return reply?.result;
}
function listSelectionChanged(route,live,info) {
    if (!live || live.pending || SnagBili.route(live.page)?.key !== route.key) return true;
    return live.selection ? live.selection.id !== info.id || live.selection.cid !== info.cid : !route.id;
}
function clearVideoPart() {
    if (!currentVideo) return;
    BiliTracks.reset();
    currentVideo = null;
    batchCaptured = null;
    videoSources = [];
    publicLookup?.abort();
    publicTracks = [];
    publicTracksAt = 0;
    frames.get(0)?.port.postMessage({type:"videoContext",route:videoRoute.key,info:null});
    scheduleRender();
}

// Read the site's public part list when navigation reused its player and the original HTML still describes the previous video.
function resolveVideo(retry = false) {
    if (!enabled || blocked || !videoRoute) return;
    if (lookupAbort || (!retry && videoLookup)) return videoLookup;
    if (currentVideo && !retry) return;
    const route = videoRoute, epoch = generation, controller = new AbortController();
    lookupAbort = controller;
    const timeout = setTimeout(() => controller.abort(),4000);
    videoLookup = (async () => {
        try {
            let live = await readBiliPlayer(tabId,route,currentVideo?.cid);
            if (epoch !== generation) return;
            if (live && SnagBili.route(live.page)?.key !== route.key) return;
            if (live?.catalogHint) BiliWorkbench.hint(batchRoute,live.catalogHint);
            if (live && (!live.knowsRoute || !route.bangumi && !live.observesLists)) {
                const files = [];
                if (!live.knowsRoute) files.push("js/bili-route.js");
                // An already open tab can enter a player through same-document navigation.
                if (!route.bangumi && !live.observesLists) files.push("js/bili-playback.js");
                await chrome.scripting.executeScript({target:{tabId,frameIds:[0]},world:"MAIN",files}).catch(() => {});
                if (epoch !== generation) return;
            }
            const target = live?.selection ? {...route,...live.selection} : route;
            let info;
            if (route.bangumi) {
                const episode = live?.episode, activeCid = episode?.active?.cid;
                const activeId = episode?.active?.epId || (!activeCid && episode?.canonicalEp);
                if (route.seasonId && currentVideo && (activeCid && currentVideo.cid !== String(activeCid) ||
                    activeId && currentVideo.episodeId !== String(activeId))) {
                    clearVideoPart();
                }
                info = SnagBili.episodeInfo(route,live?.episode);
                if (info && !info.episodeLabel && info.cid === currentVideo?.cid && currentVideo.episodeLabel) info = currentVideo;
                if (!info || !info.episodeLabel && info.cid !== currentVideo?.cid) {
                    const api = new URL("https://api.bilibili.com/pgc/view/web/season");
                    api.searchParams.set(route.episodeId ? "ep_id" : "season_id",route.episodeId || route.seasonId);
                    const response = await fetch(api,{credentials:"omit",signal:controller.signal}).catch(() => null);
                    if (response?.ok) {
                        const data = (await response.json()).result;
                        info = SnagBili.episodeInfo(route,live?.episode,data) || info;
                        if (epoch === generation && data) BiliWorkbench.publicData(batchRoute,data);
                    }
                }
            } else {
                if (route.list && (!live || live.pending || !target.id)) { clearVideoPart(); return; }
                if (target.cid && currentVideo && target.cid !== currentVideo.cid) clearVideoPart();
                const initial = SnagBili.videoInfo(target,live?.info), player = SnagBili.videoInfo(target,live?.playing);
                info = initial || currentVideo || player;
                if (!initial && player?.title && info?.cid === player.cid) info = {...info,title:player.title};
            }
            if (!route.bangumi && !info?.title) {
                const api = new URL("https://api.bilibili.com/x/web-interface/view");
                if (/^av/i.test(target.id)) api.searchParams.set("aid",target.id.slice(2));
                else api.searchParams.set("bvid",target.id);
                const response = await fetch(api,{credentials:"omit",signal:controller.signal}).catch(() => null);
                if (response?.ok) {
                    const data = (await response.json()).data;
                    info = SnagBili.videoInfo(target,data) || info;
                    if (epoch === generation && data && !route.list) BiliWorkbench.publicData(batchRoute,data);
                }
                if (info && epoch === generation && live && (route.list || live.menuCid !== info.cid)) {
                    live = await readBiliPlayer(tabId,route,info.cid);
                    if (epoch !== generation) return;
                    if (route.list && listSelectionChanged(route,live,info)) { clearVideoPart(); return; }
                }
            }
            if (epoch !== generation || !info || live && SnagBili.route(live.page)?.key !== route.key) return;
            if (currentVideo && currentVideo.cid !== info.cid) clearVideoPart();
            const sources = SnagBili.tracks(live?.dash).filter(source => SnagBili.representation(source.url)?.cid === info.cid);
            const menuMatches = String(live?.menuCid) === info.cid;
            const playback = menuMatches && live?.playback;
            const playing = SnagBili.playingTracks(playback?.urls,info.cid,playback?.qualityId);
            const picture = playing.find(file => file.kind === "video");
            const playingKey = SnagBili.representation(picture?.url)?.identity || picture?.url;
            info = {...info,batchRestricted:!!live?.batchRestricted,formats:menuMatches ? live.formats : [],canSwitch:!!playback?.canSwitch,playingKey,
                playingQuality:playback?.qualityId || 0};
            videoSources = SnagBili.mergeTracks(videoSources,[...sources,...playing]);
            if (sources.length) {
                const duration = Number(live.dash?.duration);
                if (!info.duration && Number.isFinite(duration) && duration > 0) info = {...info,duration};
            }
            currentVideo = info;
            if (live?.dash && !live.batchRestricted && menuMatches && live.dash.video?.length && sources.some(s=>s.kind === 'video')) {
                const dash = live.dash;
                const valid = [...dash.video,...(dash.audio || []),dash.flac?.audio,...(dash.dolby?.audio || [])]
                    .filter(Boolean).every(t=>SnagBili.representation(t.baseUrl)?.cid === info.cid);
                if (valid) {
                    const same = batchCaptured?.cid === info.cid && batchCaptured.dash.video[0].baseUrl === dash.video[0].baseUrl;
                    batchCaptured = {cid:info.cid,at:same ? batchCaptured.at : Date.now(),dash,tiers:info.formats.map(f=>f.id)};
                } else batchCaptured = null;
            } else batchCaptured = null;
            BiliWorkbench.playing(info);
            if (!route.bangumi && info.title) setTabTitle(tabId,info.title);
            frames.get(0)?.port.postMessage({type:"videoContext",info,sources:[...publicTracks,...videoSources]});
            scheduleRender();
        } catch { /* A captured file remains usable when the site is offline. */ }
        finally {
            clearTimeout(timeout);
            if (lookupAbort === controller) lookupAbort = null;
        }
    })();
    return videoLookup;
}

function scanFrame(id, frameId, state) {
    if (state.scanPending) return state.scanPending;
    state.requestedScan = true;
    const target = state.documentId ? { documentId:state.documentId } : { frameId };
    const context = frameId === 0 && currentVideo ? { info:currentVideo,sources:[...publicTracks,...videoSources] } : {};
    state.scanPending = chrome.tabs.sendMessage(id, { Message:"sidebarScanPage", ...context }, target)
        .then(files => acceptPageFiles(frameId,state,files))
        .finally(() => { state.scanPending = null; });
    return state.scanPending;
}

async function recoverPublicTracks(epoch, id) {
    const info = currentVideo, route = videoRoute, state = frames.get(0);
    if (!info?.id || route?.bangumi || !state?.ready || Date.now()-publicTracksAt < 60000) return;
    const known = sidebarGroups(recordsWithPageFiles(),frames,null,info,videoRoute,videoSources);
    if (!publicTracks.length && known.some(group => group.biliId === info.cid && group.kind === "video" &&
        group.tracks.filter(track => track.kind === "video" && track.codec).length >= 2 &&
        group.tracks.some(track => track.kind === "audio" && track.codec))) return;
    // Only metadata, with the site's anonymous playback options. The scan never fetches the media bytes.
    const controller = publicLookup = new AbortController();
    const timeout = setTimeout(() => controller.abort(),5000);
    try {
        const api = new URL("https://api.bilibili.com/x/player/playurl");
        if (/^av/i.test(info.id)) api.searchParams.set("avid",info.id.slice(2));
        else api.searchParams.set("bvid",info.id);
        api.searchParams.set("cid",info.cid);
        api.searchParams.set("fnval","16");
        const response = await fetch(api,{credentials:"omit",signal:controller.signal});
        if (!response.ok) return;
        const body = await response.json();
        if (body.code !== 0 || epoch !== generation) return;
        const tracks = SnagBili.tracks(body.data?.dash).filter(source => SnagBili.representation(source.url)?.cid === info.cid);
        if (!tracks.length) return;
        // A queue can advance without navigation while this public request is in flight.
        if (route.list && listSelectionChanged(route,await readBiliPlayer(id,route,info.cid),info)) return;
        if (epoch !== generation || frames.get(0) !== state || currentVideo?.cid !== info.cid) return;
        publicTracks = tracks;
        publicTracksAt = Date.now();
        const duration = Number(body.data.dash.duration);
        if (!currentVideo.duration && Number.isFinite(duration) && duration > 0) currentVideo = {...currentVideo,duration};
        await scanFrame(id,0,state);
    } catch { /* The files already seen on this page stay available while offline. */ }
    finally {
        clearTimeout(timeout);
        if (publicLookup === controller) publicLookup = null;
    }
}

function scanVideo(id, state, epoch) {
    if (state.qualityScan) return state.qualityScan;
    state.qualityScan = (async () => {
        await resolveVideo(true);
        if (epoch !== generation || frames.get(0) !== state) return false;
        const ok = await scanFrame(id,0,state);
        if (ok && epoch === generation && frames.get(0) === state) await recoverPublicTracks(epoch,id);
        return ok;
    })().finally(() => { state.qualityScan = null; });
    return state.qualityScan;
}

async function autoScanVideo(id, state, epoch) {
    // Some players publish their logged-in quality list after the sidebar first connects.
    for (const delay of [0,1500,4000]) {
        if (delay) await new Promise(resolve => setTimeout(resolve,delay));
        if (epoch !== generation || frames.get(0) !== state || !enabled || blocked) return;
        await scanVideo(id,state,epoch).catch(() => false);
        const versions = new Set(videoSources.filter(track => track.kind === "video")
            .map(track => SnagBili.representation(track.url)?.identity));
        if (versions.size >= 2 && videoSources.some(track => track.kind === "audio")) return;
    }
}

async function rescan() {
    if ($id("rescan").disabled) return;
    const epoch = generation, id = tabId;
    clearTimeout(scanTimer);
    scanLabel = "sideScanning";
    say();
    render();
    try {
        const snapshot = await chrome.runtime.sendMessage({ Message:"sidebarData", tabId:id });
        if (epoch !== generation) return;
        if (!Array.isArray(snapshot?.records)) throw new Error();
        enabled = snapshot.enabled;
        blocked = snapshot.blocked;
        if (blocked || !enabled) {
            if (blocked) records.clear();
            scanLabel = "sideRescan";
            return;
        }
        snapshot.records.forEach(addRecord);
        for (const sample of snapshot.transfers || []) SnagFormat.rememberTransfer(transfers,sample);
        const ready = [...frames].filter(([,state]) => state.ready);
        const results = await Promise.allSettled(ready.map(async ([frameId,state]) => {
            for (const [url,entry] of state.streamLists || []) {
                if (!entry.pending && !entry.list && !entry.unsupported) state.streamLists.delete(url);
            }
            await syncPlayerFiles(id,state,true);
            if (epoch !== generation || frames.get(frameId) !== state) return false;
            return frameId === 0 && videoRoute ? scanVideo(id,state,epoch) : scanFrame(id,frameId,state);
        }));
        if (epoch !== generation) return;
        if (!results.some(result => result.status === "fulfilled" && result.value)) throw new Error();
        scanLabel = "sideScanned";
        if (videoRoute && ["audio","video"].includes(filter)) {
            render();
            if (!visible.some(group => group.kind === filter && !group.rawSegment && (!group.biliId || group.info || group.point))) say(i18n.sideScanNoMedia);
        }
        scanTimer = setTimeout(() => { scanLabel = "sideRescan"; scheduleRender(); }, 1800);
    } catch {
        if (epoch === generation) { scanLabel = "sideRescan"; say(i18n.sideScanFailed); }
    } finally {
        if (epoch === generation) render();
    }
}

function connectFrame(frame, epoch, canInject = true) {
    if (epoch !== generation) return;
    if (frame.url === "about:srcdoc") {
        srcdocFrames.set(frame.frameId,frame.documentId);
        scheduleRender();
    }
    else srcdocFrames.delete(frame.frameId);
    if (!availableTab || blocked || !/^https?:/.test(frame.url || "")) return;
    const existing = frames.get(frame.frameId);
    if (existing) {
        if (!frame.documentId || existing.documentId === frame.documentId) return;
        existing.port.disconnect();
    }
    const targetTab = tabId;
    const port = chrome.tabs.connect(tabId, { name:"snag-sidebar", frameId:frame.frameId,...(frame.documentId && {documentId:frame.documentId}) });
    const state = { port, frameId:frame.frameId, url:frame.url, items:[], serial:++connectionId, documentId:frame.documentId, ready:false, fileRevision:0 };
    frames.set(frame.frameId, state);
    port.onDisconnect.addListener(() => {
        const disconnected = chrome.runtime.lastError;
        state.manifestCache?.controller.abort();
        if (frames.get(frame.frameId) !== state) return;
        frames.delete(frame.frameId);
        if (canInject && !state.ready && disconnected) {
            // Tabs that were already open during installation have no content script yet.
            chrome.scripting.executeScript({ target:{ tabId:targetTab, frameIds:[frame.frameId] }, files:["js/bili-route.js","js/sidebar-bili.js","js/media-formats.js","js/sidebar-player.js","js/image-sources.js","js/page-images.js","js/sidebar-page.js"] })
                .then(() => connectFrame(frame,epoch,false)).catch(() => {});
        }
        if (picked?.serial === state.serial) { picked = null; say(i18n.sideGone); }
        if (!frames.size) stopPicker();
        scheduleRender();
    });
    port.onMessage.addListener(message => {
        if (epoch !== generation || frames.get(frame.frameId) !== state) return;
        if (message.type === "elements") {
            if (frame.frameId === 0 && videoRoute && enabled) {
                if (!currentVideo && !videoRoute.bangumi && !videoRoute.list && message.info?.route === videoRoute.key) currentVideo = message.info;
                else if (currentVideo && !state.ready) port.postMessage({type:"videoContext",info:currentVideo});
                else resolveVideo();
            }
            const priorMedia = new Map(state.items.filter(item => choices.has(item.key)).map(item => [item.id,item]));
            state.items = message.list.map((item,index) => ({ ...item, attachmentOrder:item.attachment ? index : undefined, key:"element:" + state.serial + ":" + item.id,
                serial:state.serial, frameId:frame.frameId, documentId:frame.documentId }));
            SidebarImages.observe(state);
            for (const item of state.items) {
                const prior = priorMedia.get(item.id);
                if (!prior) continue;
                const newSource = prior.current !== item.current && !item.youtubeId && !item.sources.some(source => source.url === prior.current);
                if (prior.youtubeId !== item.youtubeId || newSource) choices.delete(item.key);
            }
            state.playlists = message.playlists;
            state.segments = message.segments;
            state.videoSegments = message.videoSegments;
            state.documentStart = message.documentStart;
            state.referrerPolicy = message.referrerPolicy;
            state.imagePageTitle = message.imagePageTitle;
            state.watchRevision = message.watchRevision;
            syncPlayerFiles(targetTab,state).catch(() => {});
            if (picked?.serial === state.serial && !state.items.some(item => item.key === picked.key)) {
                picked = directPick = null;
                say(i18n.sideGone);
            }
            const first = !state.ready;
            if (first && picking) port.postMessage({ type:"pick", active:true,kind:filter });
            state.ready = true;
            if (first && frame.frameId === 0 && videoRoute && enabled) {
                autoScanVideo(targetTab,state,epoch).catch(() => {});
            }
            scheduleRender();
        } else if (message.type === "playlistText" && enabled && !blocked) {
            receivePlaylistText(state,message);
            scheduleRender();
        } else if (message.type === "leafCodec" && enabled && !blocked) {
            const entry = state.streamLists?.get(message.playlist);
            if (entry?.probeUrl && entry.probeUrl === message.url) {
                entry.codec = message.codec;
                scheduleRender();
            }
        } else if (message.type === "scanFiles" && enabled && !state.requestedScan) {
            acceptPageFiles(frame.frameId, state, message.files).catch(() => {});
        } else if (message.type === "playbackList" && frame.frameId === 0 && message.route === videoRoute?.key && enabled && !blocked) {
            // Let any earlier scan finish so it cannot overwrite the list the player just received.
            Promise.resolve(state.qualityScan).then(() => {
                if (epoch === generation && frames.get(0) === state) return scanVideo(targetTab,state,epoch);
            }).catch(() => {});
        } else if (message.type==='pickedImageData' && picking) {
            if (message.first) state.inlineData={id:message.id,chunks:[]};
            if (state.inlineData?.id===message.id) state.inlineData.chunks.push(message.chunk);
        } else if (message.type==='imageUnavailable' && picking) {
            stopPicker(); say(i18n.sidePreviewUnavailable); render();
        } else if (message.type === "picked" && picking) {
            const item = state.items.find(entry => entry.id === message.id);
            if (!item) return;
            const inlineUrl=state.inlineData?.id===item.id && state.inlineData.chunks.join('');
            stopPicker();
            picked = item;
            directPick = null;
            if (message.file && item.role==='inline' && inlineUrl && !excludedCaptureUrl(inlineUrl)) {
                const request=directPick={key:item.key,url:item.current};
                chrome.runtime.sendMessage({Message:'sidebarDirectFile',tabId,...message.file,name:item.title || i18n.sideImages,kind:'image',inline:true}).then(record=>{
                    if (directPick===request && record) { request.record={...record,url:inlineUrl}; scheduleRender(); }
                }).catch(()=>{});
            }
            filter = item.kind;
            selections.clear();
            multi = false;
            say();
            render();
            $id("back").focus({ preventScroll:true });
        } else if (message.type === "cancel" && picking) {
            stopPicker(); say(); render();
        } else if (message.type === "located") {
            say(message.found ? "" : i18n.sideGone);
        }
    });
}

function setTabTitle(id,title) {
    const select = $id("scope"), option = [...select.options].find(item => item.value === String(id));
    if (!option || option.text === title) return;
    const selected = option.selected;
    option.replaceWith(new Option(title,String(id),false,selected));
    if (selected) {
        select.value = String(id);
        if (filter === 'other') updateBatch();
    }
}
async function tabOptions() {
    const revision = ++tabQuery, epoch = generation;
    const tabs = await chrome.tabs.query({ windowId });
    if (revision !== tabQuery || epoch !== generation) return;
    const select = $id("scope");
    const options = tabs.filter(tab => tab.id === tabId || /^https?:/.test(tab.url || "") && !/#snag-segments=job-[a-f\d-]{36}$/.test(tab.url))
        .map(tab => new Option((tab.id === tabId && !videoRoute?.bangumi && currentVideo?.title) || tab.title || tab.url || i18n.currentPage,
            tab.id,false,tab.id === tabId));
    select.options.length = 0;
    select.append(...options);
    select.value = String(tabId);
}
async function refreshTab(id, nextUrl) {
    BiliTracks.reset();
    ImageViewer.close(false);
    const epoch = ++generation;
    sourcePageUrl = "";
    sourcePagePrivate = false;
    lookupAbort?.abort();
    publicLookup?.abort();
    lookupAbort = videoLookup = videoRoute = currentVideo = null;
    batchCaptured = batchRoute = null;
    watchId = "";
    videoSources = [];
    publicLookup = null;
    publicTracks = [];
    publicTracksAt = 0;
    clearTimeout(scanTimer);
    scanLabel = "sideRescan";
    for (const frame of frames.values()) frame.port.disconnect();
    frames.clear(); srcdocFrames.clear(); records.clear(); selections.clear(); choices.clear(); outcomes.clear(); tierRequests.clear();
    transfers.clear();
    for (const row of rows.values()) removeRow(row);
    rows.clear();
    if ($id('batch-confirm').open) $id('batch-confirm').close();
    imageDimensions([]);
    SidebarImages.reset();
    $id("small-images").open = false;
    tabId = G.tabId = id;
    if (!$id("playback-view").hidden) loadPlayback();
    picking = multi = blocked = availableTab = false;
    loading = true;
    enabled = true;
    picked = null;
    directPick = null;
    limit = 45;
    $id("segments").open = $id("help").open = false;
    say();
    render();
    try {
        const tab = await chrome.tabs.get(id);
        if (epoch !== generation) return;
        sourcePageUrl = nextUrl || tab.url || "";
        sourcePagePrivate = !!tab.incognito;
        availableTab = /^https?:/.test(tab.url || "");
        videoRoute = SnagBili.route(nextUrl || tab.url);
        batchRoute = BiliCatalog.route(nextUrl || tab.url);
        watchId = SnagPlayer.youtubeId(nextUrl || tab.url);
        windowId = tab.windowId;
        await tabOptions();
        let snapshot = await chrome.runtime.sendMessage({ Message:"sidebarData", tabId:id });
        // The service worker may be waking up from sleep.
        for (let tries = 0; epoch === generation && !Array.isArray(snapshot?.records) && tries < 8; tries++) {
            await new Promise(resolve => setTimeout(resolve, 120));
            snapshot = await chrome.runtime.sendMessage({ Message:"sidebarData", tabId:id });
        }
        if (epoch !== generation) return;
        if (!Array.isArray(snapshot?.records)) throw new Error(i18n.dataFetchFailed);
        enabled = snapshot.enabled;
        blocked = snapshot.blocked;
        BiliWorkbench.navigate(enabled && !blocked ? batchRoute : null,id,epoch);
        if (blocked) records.clear();
        else snapshot.records.forEach(addRecord);
        for (const sample of snapshot.transfers || []) SnagFormat.rememberTransfer(transfers,sample);
        if (availableTab && !blocked) {
            const list = await chrome.webNavigation.getAllFrames({ tabId:id });
            for (const frame of list || []) connectFrame(frame, epoch);
        }
    } catch {
        if (epoch === generation) {
            BiliWorkbench.navigate(null,id,epoch);
            if (availableTab) say(i18n.dataFetchFailed);
        }
    } finally {
        if (epoch === generation) { loading = false; render(); }
    }
}

// Fetch preview media only for cards near the viewport. Never start a player in the list.
const thumbs = new IntersectionObserver(entries => {
    for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const box = entry.target;
        thumbs.unobserve(box);
        const { preview, medium } = box.dataset;
        if (!preview) continue;
        const image = el(medium);
        if (box.imageGroup) {
            image.alt=''; image.decoding='async'; image.referrerPolicy='no-referrer';
            box.append(image);
            box.stopImage=imagePreview(image,box.imageGroup,false,values=>{ if (!values) { image.remove(); box.classList.add('placeholder'); } });
            continue;
        }
        if (medium === "video") {
            image.muted = true;
            image.preload = "metadata";
            image.playsInline = true;
        } else { image.alt = ""; image.decoding = "async"; image.referrerPolicy = "no-referrer"; }
        image.addEventListener("error", () => {
            image.remove();
            box.classList.add("placeholder");
        }, { once:true });
        image.src = preview;
        box.append(image);
    }
}, { rootMargin:"100px" });

function thumbnail(box, group, record) {
    let preview = "", medium = "img";
    if (group.kind === "image") preview = record.inline ? group.point.key : record.url;
    else if (group.kind === "video" || group.kind === "audio") {
        const poster = group.info?.poster || group.point?.poster || "";
        if (/^(https?:\/\/|data:image\/jpeg;base64,)/i.test(poster)) preview = poster;
        else if (group.kind === "video" && !group.biliId && !group.rawSegment && !isM3U8(record) && !isMPD(record) && /^https?:/.test(record.url)) {
            const url = new URL(record.url);
            url.hash = "t=0.1";
            preview = url.href;
            medium = "video";
        }
    }
    box.imageGroup=group.kind==='image' ? group : null;
    if (box.dataset.preview === preview && box.dataset.medium === medium) return;
    box.stopImage?.(); box.stopImage=null;
    thumbs.unobserve(box);
    box.replaceChildren(el("span",group.rawSegment ? i18n.sideSegment : group.kind === "video" ? i18n.sideNoPreview : i18n(types[group.kind])));
    box.classList.toggle("placeholder", !preview);
    box.dataset.preview = preview;
    box.dataset.medium = medium;
    if (preview) thumbs.observe(box);
}

function stopDetail(row) {
    row.stopPreview?.();
    row.stopPreview = null;
    const pane = row.node.querySelector(".details");
    pane.replaceChildren();
    pane.hidden = true;
    row.node.querySelector(".toggle-details").setAttribute("aria-expanded","false");
}
function fileDetailText(group,track) {
    const record = track.record, duration = group.info?.duration || group.point?.duration || track.duration;
    const size = isM3U8(record) || isMPD(record) ? downloadSize(group,track,duration).text : record.size > 0 && bytes(record.size);
    return [record.name,record.type,track.qualityId && track.label,...encodingStats(track,duration),size].filter(Boolean).join(" · ");
}
function showDetails(row) {
    stopDetail(row);
    const group = row.group;
    const pane = row.node.querySelector(".details");
    pane.hidden = false;
    row.detailPoint = group.point?.key;
    row.detailOriginals = group.originals?.join('\n');
    row.node.querySelector(".toggle-details").setAttribute("aria-expanded","true");
    if (group.playerOnly || choice(group).segments) {
        const point = group.point, frame = frames.get(point.frameId);
        row.detailUrl = group.playerOnly ? point.current : undefined;
        const host = el("div",null,"detail-preview");
        pane.append(host);
        if (point.protectedMedia || !frame || frame.serial !== point.serial) host.textContent = i18n.sidePreviewUnavailable;
        else row.stopPreview = framePreview(host,point,frame);
        if (!group.playerOnly) {
            const details = encodingStats(choice(group),point.duration).join(" · ");
            if (details) pane.append(el("div",details,"detail-info"));
        }
        return;
    }
    const track = choice(group), record = track.record;
    row.detailUrl = record.url;
    const link=record.inline ? null : el('a',record.url);
    if (link) { link.target='_blank'; link.rel='noreferrer'; link.href=record.url; }
    if (group.kind === "image") {
        const img = el("img",null,"image-preview"), info=el('p',SidebarImages.facts(track).join(' · '),'detail-info');
        img.alt = title(group,record); img.referrerPolicy='no-referrer';
        pane.append(img,info);
        const preview=original=>imagePreview(img,group,original,(values,url)=>{
            if (!values) { info.textContent=i18n.sidePreviewUnavailable; return; }
            const m=url===record.url ? track.image : {};
            if (link) { link.href=url; link.textContent=url; }
            info.textContent=[original && group.originals?.length && !group.originals.includes(url) && i18n.imageUsedCapture,
                values.width+' × '+values.height,values.type?.startsWith('image/') ? SnagFormat.extension({type:values.type}).toUpperCase() : m.format,
                (values.size || m.size) && bytes(values.size || m.size)].filter(Boolean).join(' · ');
        });
        row.stopPreview=preview(false);
        if (group.originals?.length) {
            const original=el('button',i18n.imageViewOriginal,'image-original');
            original.onclick=()=>{ row.stopPreview(); row.stopPreview=preview(true); };
            pane.append(original);
        }
    } else if (["video","audio"].includes(group.kind)) row.stopPreview = detailPreview(pane,group,track);
    if (group.kind!=='image') pane.append(el("div",fileDetailText(group,track),"detail-info"));
    if (link) pane.append(link);
    const actions = el("div",null,"detail-actions");
    const copy = el("button",i18n.sideCopyLink);
    copy.onclick = () => copyTracks([link && link.href!==record.url ? {...track,record:{...record,url:link.href}} : track]);
    actions.append(copy);
    if (!G.disableInternalDownloader && record.requestId && group.kind !== "video" && group.kind !== "audio") {
        const retry = el("button",i18n.downloadWithRequestHeader);
        retry.onclick = () => startMedia(group).catch(error => say(error.message));
        actions.append(retry);
    }
    if (isM3U8(record) || isMPD(record)) {
        const parser = el("button",i18n.parser);
        parser.onclick = () => openParser(downloadData(track)).catch(error => say(error.message));
        actions.append(parser);
    }
    pane.append(actions);
}

function createRow(group) {
    const node = $id(group.playerOnly ? "player-template" : "card-template").content.firstElementChild.cloneNode(true);
    const row = { node, group };
    for (const text of node.querySelectorAll("[data-i18n]")) text.textContent = i18n(text.dataset.i18n);
    node.querySelector(".toggle-details").title = i18n.sideDetails;
    node.querySelector(".toggle-details").onclick = () => node.querySelector(".details").hidden ? showDetails(row) : stopDetail(row);
    node.querySelector(".locate").onclick = async () => {
        const point = row.group.point;
        const frame = frames.get(point?.frameId);
        if (!frame || frame.serial !== point.serial) { say(i18n.sideGone); return; }
        await chrome.tabs.update(tabId, { active:true });
        if (frames.get(point.frameId) === frame) frame.port.postMessage({ type:"locate", id:point.id });
    };
    if (group.playerOnly) return row;
    if (group.kind==='image') {
        row.imageSummary=el('p',null,'image-summary');
        node.querySelector('.caption').append(row.imageSummary);
        const thumb=node.querySelector('.thumb');
        thumb.removeAttribute('aria-hidden'); thumb.setAttribute('role','button'); thumb.tabIndex=0;
        row.viewerButton = node.querySelector('.image-open-viewer');
        row.viewerButton.title = i18n.imageBrowse;
        row.viewerButton.onclick = () => ImageViewer.open(row.group);
        const activate=()=>multi ? node.querySelector('.check').click() : ImageViewer.open(row.group);
        thumb.onclick=activate;
        thumb.onkeydown=e=>{ if (e.key==='Enter' || e.key===' ') { e.preventDefault(); activate(); } };
    }
    if (group.kind === 'video' || group.kind === 'audio')
        node.querySelector('.resource-tools').append(node.querySelector('.download-state'));
    node.onclick = event => {
        if (multi && !event.target.closest('button,label,input,select,a,details,.details,[role="button"]')) node.querySelector('.check').click();
    };
    attachDownloadModes(row);
    node.querySelector(".download").onclick = () => downloadGroup(row.group).catch(error => say(error.message));
    node.querySelector(".check").onchange = event => setGroupSelected(row.group.key,event.target.checked);
    node.querySelector(".quality").onchange = event => {
        tierRequests.delete(row.group.key);
        choices.set(row.group.key, event.target.value);
        updateRow(row,row.group);
    };
    node.querySelector(".encoding").onchange = node.querySelector(".quality").onchange;
    node.querySelector(".quality-tier").onchange = event => selectTier(row,event.target.value);
    return row;
}

function updateRow(row, group) {
    const node = row.node, point = group.point;
    row.group = group;
    node.dataset.kind = group.kind;
    const locate = node.querySelector(".locate");
    locate.disabled = !point;
    locate.title = point ? i18n.sideLocate : i18n.sideNoLocation;
    locate.lastElementChild.textContent = locate.title;
    const decoded = group.kind === "video" && SnagPlayer.playbackQuality(point);
    const liveTrack = decoded && group.info?.playingKey && group.tracks.find(t => t.key === group.info.playingKey);
    const liveQuality = liveTrack && fileQuality(group,liveTrack);
    const playing = liveQuality && parseInt(liveQuality,10) === parseInt(decoded,10) ? liveQuality : decoded;
    const playback = node.querySelector(".playback-quality");
    playback.textContent = playing ? i18n("sidePlayingResolution",playing) : "";
    playback.hidden = !playing;
    const fileMeta = node.querySelector(".file-meta");
    if (group.playerOnly) {
        node.querySelector("h3").textContent = point.ad ? i18n.sideAdvertisement : point.title || i18n.video;
        fileMeta.textContent = [!playing && point.playing && i18n.sidePlayingNow,point.duration && secToTime(point.duration),
            point.protectedMedia ? i18n.sideProtectedPlayer : i18n.sidePlayerNoFile].filter(Boolean).join(" · ");
        thumbnail(node.querySelector(".thumb"),group,{});
        if (!node.querySelector(".details").hidden && row.detailUrl !== point.current) showDetails(row);
        return;
    }
    const track = choice(group), record = track.record;
    const heading = node.querySelector("h3");
    heading.textContent = title(group,record);
    if (group.kind === "image") {
        heading.title = heading.textContent;
        const thumb = node.querySelector('.thumb');
        thumb.setAttribute('aria-label', (multi ? i18n.sideSelect : i18n.imageBrowse) + ' · ' + heading.textContent);
        row.viewerButton.hidden = !multi;
    }
    node.querySelector(".check").checked = selections.has(group.key);
    node.querySelector(".select-resource").hidden = !multi;
    node.querySelector(".select-resource span").textContent = i18n.sideSelect+' · '+heading.textContent;
    const split = usesSeparateAudio(group,track);
    const paired = split && defaultAudioTrack(group);
    const resolution = fileQuality(group,track);
    const duration = group.info?.duration || point?.duration || track.duration;
    playback.hidden = !playing || playing === resolution;
    const selector = node.querySelector(".quality");
    const variants = group.kind === "image" ? [track] : group.tracks.filter(item => item.kind === group.kind);
    const {versions,siteTier} = displayTiers(row,variants,track,duration);
    const quality = siteTier || resolution;
    selector.hidden = versions.length < 2;
    if (!selector.hidden) {
        selectOptions(selector,versions.map(item => [item.key,qualityLabel(group,item,duration,siteTier)]),track.key);
        selector.title = selector.selectedOptions[0]?.textContent || "";
        selector.setAttribute("aria-label",i18n.sideVersion);
    }
    const {gif} = showFileMetadata(row,track,quality,duration,split,paired);
    const button = node.querySelector(".download");
    const jobs = cardJobs(track,group);
    const video = group.kind === "video" && !group.rawSegment;
    let downloadLabel = i18n.download;
    if (gif) downloadLabel = i18n.mediaDownloadGif;
    else if (video) downloadLabel = quality ? i18n("sideDownloadAt",quality) : i18n.mediaDownloadVideo;
    if (split && !paired) downloadLabel = i18n.mediaFindAudio;
    if (group.rawSegment) downloadLabel = i18n.sideSaveSegment;
    button.title = button.textContent = downloadLabel;
    const modes = node.querySelector(".download-modes");
    const outcome = outcomes.get(track.key);
    const changing = !!tierRequests.get(group.key)?.pending;
    button.disabled = changing || !!outcome?.pending || jobs.some(job => !job.clip && (!separateJob(job) || job.mode === 'mkv') && activeJob(job));
    const canClip = ClipPanel.available(group,track);
    if (!canClip && group.kind==='audio') ClipPanel.inspect(row);
    const clip = modes.querySelector('.open-clip');
    clip.hidden = !canClip;
    clip.textContent = gif ? i18n.mediaClipMp4 : i18n.mediaClipMenu;
    modes.querySelector('[data-mode="audio"]').hidden = !video || gif;
    const picture = modes.querySelector('[data-mode="video"],[data-mode="full"]');
    picture.hidden = !video;
    picture.dataset.mode = gif ? 'full' : 'video';
    picture.textContent = gif ? i18n.mediaOriginalMp4 : i18n.mediaVideoOnly;
    BiliTracks.update(row,changing);
    modes.hidden = (!video && !canClip) || changing;
    node.querySelector(".toggle-details").disabled = changing;
    if (row.outcome !== outcome || row.jobs?.length !== jobs.length || jobs.some((job,i) => job !== row.jobs[i])) {
        row.jobs = jobs;
        row.outcome = outcome;
        const status = node.querySelector(".download-state");
        status.dataset.state = jobs.some(separateJob) ? '' : jobs[0]?.state || (outcome?.text === i18n.sideInterrupted ? 'failed' : '');
        if (jobs.length) cardJobActions(status,jobs,row);
        else {
            const restoreFocus = status.contains(document.activeElement);
            delete status.dataset.clips;
            delete status.dataset.activeJob; status.replaceChildren();
            if (outcome?.text) {
                const message = el('span',outcome.text,'job-message');
                message.title = outcome.text; status.append(message);
            }
            if (outcome?.tabId) {
                const follow = jobButton(status,i18n.sideProgress,'info');
                follow.onclick = () => chrome.tabs.update(outcome.tabId,{ active:true }).catch(() => { outcomes.delete(track.key); scheduleRender(); });
            } else if (outcome?.pending && outcome.fileId != null) {
                jobButton(status,i18n.mediaCancel,'close').onclick = () => chrome.downloads.cancel(outcome.fileId).catch(error => say(error.message));
            } else if (status.dataset.state === 'failed') {
                jobButton(status,i18n.retryDownload).onclick = () => button.click();
                jobButton(status,i18n.close).onclick = () => { outcomes.delete(track.key); scheduleRender(); };
            }
            if (restoreFocus) (status.querySelector('button') || button).focus({preventScroll:true});
        }
    }
    thumbnail(node.querySelector(".thumb"),group,record);
    if (!node.querySelector(".details").hidden) {
        if (row.activeTrack !== track.key || row.detailPoint !== point?.key || row.detailUrl !== record.url || row.detailOriginals!==group.originals?.join('\n')) showDetails(row);
        else if (track.qualityId || isM3U8(record) || isMPD(record)) node.querySelector(".detail-info").textContent = fileDetailText(group,track);
    }
    row.activeTrack = track.key;
}
function removeRow(row) {
    BiliTracks.detach(row);
    const box=row.node.querySelector(".thumb");
    thumbs.unobserve(box); box.stopImage?.();
    stopDetail(row);
    row.node.remove();
}

function resolvePickedFile() {
    if (!picked || !enabled || blocked || groups.some(group => group.point?.key === picked.key)) return;
    const item = frames.get(picked.frameId)?.items.find(item => item.key === picked.key);
    if (!item?.loaded || !/^https?:\/\//i.test(item.current) && !directPick?.record?.inline) return;
    if (directPick?.key === item.key && directPick.url === item.current) {
        if (directPick.record) {
            const kind = item.kind === "other" ? resourceKind(directPick.record) : item.kind;
            groups.push({ key:item.key, kind, point:item, tracks:[
                { key:item.key + ":" + item.current, kind, record:directPick.record }
            ] });
        }
        return;
    }
    const request = directPick = { key:item.key, url:item.current };
    chrome.runtime.sendMessage({ Message:"sidebarDirectFile", tabId, url:item.current, kind:item.kind, ...item.linkFile }).then(record => {
        if (request !== directPick || !record?.url) return;
        request.record = record;
        scheduleRender();
    }).catch(() => {});
}

function playerOrder(group) {
    if (group.playerOnly) return group.point.playing ? -1 : -2;
    const point = group.point;
    if (group.kind !== 'video' || point?.kind !== 'video' || !point.loaded || point.ended) return 0;
    return point.playing ? 2 : 1;
}
function render() {
    const files = recordsWithPageFiles();
    const streams = enabled && !blocked ? genericStreamMatches(files,frames,true,transfers) : new Map();
    groups = blocked ? [] : sidebarGroups(files, frames, picked?.key, currentVideo, videoRoute, [...publicTracks,...videoSources],streams);
    if (!enabled) groups = groups.filter(group => !group.playerOnly);
    resolvePickedFile();
    groups = SidebarImages.catalog(groups,frames,picked?.key);
    const pickedGroup = picked && (groups.find(group => group.point?.key === picked.key && group.kind === picked.kind) ||
        groups.find(group => group.point?.key === picked.key));
    if (pickedGroup) filter = pickedGroup.kind;
    const hasPlayer = groups.some(g => g.kind === "video" && g.point?.loaded && !g.point.ad && !g.playerOnly);
    const secondary = group => hasPlayer && !group.point && group.kind === "video" && group.tracks.every(({record}) =>
        record.fromSrcdoc || (srcdocFrames.has(record.frameId) && (!record.documentId || srcdocFrames.get(record.frameId) === record.documentId)));
    const folded = group => group.noise && group !== pickedGroup;
    const totals = { all:groups.filter(g=>!g.rawSegment && !folded(g)).length, video:0, image:0, audio:0, other:0 };
    for (const group of groups) if (!group.rawSegment && !folded(group) && !secondary(group)) totals[group.kind]++;
    for (const [type,button] of filterButtons) {
        button.lastElementChild.textContent = totals[type];
        button.setAttribute("aria-pressed", String(filter === type));
    }
    visible = groups.filter(group => picked ? group.point?.key === picked.key && group.kind === filter :
        filter === "all" || group.kind === filter && !secondary(group));
    if (G.reverse) visible.reverse();
    if (filter === 'other') visible.sort((a,b) => {
        const linked = Number(isPageAttachment(b)) - Number(isPageAttachment(a));
        if (linked || !isPageAttachment(a)) return linked;
        return a.point.frameId-b.point.frameId || a.point.attachmentOrder-b.point.attachmentOrder;
    });
    const imageView = filter==='image', smallImages=$id('small-images');
    $id('image-tools').hidden = !imageView || !!picked;
    $id('image-layout').textContent = imageGrid ? i18n.imageList : i18n.imageGrid;
    for (const box of [$id('cards'),$id('small-image-cards')]) {
        box.classList.toggle('image-view',imageView);
        box.classList.toggle('image-grid',imageView && imageGrid);
    }
    const sizeRequested=imageView && !picked && ($id('image-min').value!=='0' || $id('image-sort').value==='pixels');
    const format=$id('image-format').value;
    imageDimensions(sizeRequested ? visible.filter(g=>!format || !g.tracks[0].image.format || g.tracks[0].image.format===format) : []);
    if (imageView && !picked) visible = visible.filter(SidebarImages.matches);
    const small = visible.filter(folded);
    smallImages.hidden = !small.length;
    smallImages.querySelector('summary').textContent = i18n.imageSmall+' ('+small.length+')';
    visible = visible.filter(g=>!folded(g) || smallImages.open);
    const raw = visible.filter(group => group.rawSegment);
    const regular = visible.filter(group => !group.rawSegment && !folded(group));
    if (imageView) regular.sort(SidebarImages.compare);
    else if (filter === 'video' || filter === 'all') regular.sort((a,b) => playerOrder(b) - playerOrder(a));
    const canSelect = visible.some(group => group.tracks.length) ||
        (multi && imageView && groups.some(group => group.kind === 'image' && group.tracks.length));
    if (multi && !canSelect) { multi = false; selections.clear(); }
    const segments = $id("segments");
    segments.hidden = !raw.length;
    segments.querySelector("summary").textContent = i18n.sideSegments + " (" + raw.length + ")";
    const listed = regular.slice(0,limit);
    const fragments = segments.open ? raw.slice(0,limit) : [];
    const smallRows = smallImages.open ? small.sort(SidebarImages.compare).slice(0,limit) : [];
    const keep = new Set([...listed,...fragments,...smallRows].map(group => group.key));
    for (const [key,row] of rows) {
        if (!keep.has(key)) { removeRow(row); rows.delete(key); }
    }
    for (const [parent,entries] of [[$id("cards"),listed],[$id("segment-cards"),fragments],[$id("small-image-cards"),smallRows]]) {
        entries.forEach((group,index) => {
            const row = rows.get(group.key) || createRow(group);
            rows.set(group.key,row);
            updateRow(row,group);
            if (parent.children[index] !== row.node) parent.insertBefore(row.node,parent.children[index] || null);
        });
    }
    $id("load-more").hidden = regular.length <= limit && (!segments.open || raw.length <= limit) && (!smallImages.open || small.length<=limit);
    $id("selection-tools").hidden = !picked;
    $id("multi").hidden = (!!picked && !multi) || !canSelect;
    $id("multi").textContent = multi ? i18n.sideDone : i18n.sideMulti;
    $id("multi").setAttribute("aria-pressed",String(multi));
    $id("pick").textContent = picking ? i18n.sideCancelPick : i18n.sidePick;
    $id("pick").setAttribute("aria-pressed",String(picking));
    $id("pick").disabled = blocked || !availableTab || ![...frames.values()].some(frame => frame.ready);
    $id("rescan").textContent = i18n(scanLabel);
    $id("rescan").disabled = $id("pick").disabled || !enabled || loading || scanLabel === "sideScanning";
    $id("reload-page").disabled = !availableTab || blocked || !enabled || loading;
    const empty = $id("empty");
    let message = "";
    if (blocked) message = i18n.isBlockedSite;
    else if (availableTab && !visible.length) {
        if (!enabled) message = i18n.sidePaused;
        else if (loading) message = i18n.loadingData;
        else if (picked) message = i18n.sideWaiting;
        else if (imageView && !small.length && groups.some(g => g.kind === "image")) message = i18n.imageNoMatch;
    }
    empty.textContent = message;
    empty.hidden = !message;
    $id("help").hidden = !availableTab || blocked || !enabled || G.version < 102;
    updateBatch();
    ImageViewer.update(regular,smallImages.open ? small : []);
}
function selectableGroups() {
    return visible.filter(group=>group.tracks.length && !group.noise &&
        (!group.rawSegment || $id("segments").open));
}
function selectedGroups() {
    if (!selections.size) return [];
    const candidates = filter === 'image' ? groups : visible;
    const selected = candidates.filter(group => selections.has(group.key));
    return filter === 'image' && G.reverse ? selected.reverse() : selected;
}
function setGroupSelected(key,checked) {
    if (checked) selections.add(key);
    else selections.delete(key);
    if (!multi && checked) {
        multi = true;
        render();
        return;
    }
    const check = rows.get(key)?.node.querySelector('.check');
    if (check) check.checked = checked;
    updateBatch();
}
function fileFolder() {
    return SnagFolders.component($id('scope').selectedOptions[0]?.text) || i18n.sideFiles;
}
function updateBatch() {
    const selectable = selectableGroups();
    const selected = selectedGroups();
    $id("batch").hidden = !multi;
    const destination = $id('attachment-destination');
    destination.hidden = !multi || filter !== 'other' || !batchFolder;
    if (!destination.hidden) {
        const config = batchFolder.config;
        const local = config.mode === 'local';
        const root = local ? config.handle?.name || i18n.folderLocal : i18n.folderBrowser;
        const path = [!local && config.relative,fileFolder()].filter(Boolean).join('/');
        destination.textContent = i18n('batchDestination',SnagFolders.displayPath(root,path));
    }
    $id("select-all").checked = !!selectable.length && selectable.every(group=>selections.has(group.key));
    const markedInScope = filter === 'image' ? selectable.some(group => selections.has(group.key)) : selected.length > 0;
    $id("select-all").indeterminate = markedInScope && !$id("select-all").checked;
    const count = $id('image-selection-count');
    count.hidden = !multi || filter !== 'image';
    if (!count.hidden) {
        const outside = selected.length - visible.filter(group => selections.has(group.key)).length;
        const label = outside ? i18n('imageSelectionHidden',[String(selected.length),String(outside)]) :
            i18n('imageSelectionCount',[String(selected.length)]);
        if (count.textContent !== label) count.textContent = label;
    }
    $id("image-folder-option").hidden = !(filter==='image' || selected.length && selected.every(g=>g.kind==='image'));
    $id("image-number-option").hidden = $id("image-folder-option").hidden;
    $id("select-all").disabled = !selectable.length;
    $id("copy-selected").disabled = !selected.length || selected.some(group => tierRequests.get(group.key)?.pending);
    $id("save-selected").disabled = $id("copy-selected").disabled;
    if (selected.some(group => choice(group)?.segments)) $id("copy-selected").disabled = true;
    $id("save-selected").textContent = i18n.download + " (" + selected.length + ")";
}

function downloadData(track,group) {
    const data = { ...track.record };
    data.parsing = isM3U8(data) ? "m3u8" : isMPD(data) ? "mpd" : false;
    if (group?.kind === 'image') {
        data.downFileName = imageName(group,track,true);
        return data;
    }
    const suffix = data.parsing || SnagFormat.extension(data);
    if (G.TitleName && group?.kind === 'video' && SnagFormat.xGifId(data.url)) data._title = title(group,data);
    let name = (data.name || data.title || "media").replace(/[/\\]/g,"_");
    if (!/\.[a-z\d]{1,8}$/i.test(name) && /^[a-z\d]{1,8}$/i.test(suffix || "")) name += "." + suffix;
    data.downFileName = filterFileName(G.TitleName ? templates(G.downFileName,data) || name : name);
    // With only a DOM URL and no suffix, let the browser name the file from its response.
    if (data.fromPage && !data.ext && !G.TitleName) delete data.downFileName;
    return data;
}
async function copyTracks(tracks) {
    try {
        await navigator.clipboard.writeText(tracks.map(track => copyLink(downloadData(track))).join("\n"));
        say(i18n.copiedToClipboard);
    } catch { say(i18n.sideCopyFailed); }
}
async function downloadGroup(group,destination) {
    if (isPageAttachment(group)) return startAttachment(group,destination);
    if (BiliTracks.selection(group)) return startMedia(group,'mkv',null,destination);
    if (!destination) return withDestination(false,null,target => downloadGroup(group,target));
    const track = choice(group);
    if (track.record.inline) {
        return destination.ticket ? startMedia(group,'full',null,destination) : downloadTrack(track,destination,group);
    }
    if (group.kind==='image' && (track.record.fromPage && !G.TitleName || destination.imageBatch || SidebarImages.urls(group).length>1 || track.image?.protectedPreview || SnagImageSources.needsReferrer(new URL(track.record.url))))
        return startMedia(group,'full',null,destination);
    if (group.kind === "video" || group.kind === "audio" || destination.ticket || group.kind !== 'image' && destination.path && !downloadData(track).downFileName)
        return startMedia(group,mainDownloadMode(group,track),null,destination);
    await downloadTrack(track,destination,group);
}
async function downloadTrack(track,destination,group) {
    if (outcomes.get(track.key)?.pending) return;
    const epoch = generation;
    const origin = {sourceUrl:sourcePageUrl,sourceIncognito:sourcePagePrivate,
        title:group ? title(group,track.record) : track.record.name};
    outcomes.set(track.key,{ text:i18n.sideDownloading, pending:true });
    scheduleRender();
    try {
        const data = downloadData(track,group);
        if (G.clipboard) await getClipboardText(data);
        const filename = destination.path && group?.kind === 'image' ? SnagFolders.relative(destination.path+'/'+data.downFileName) :
            destination.path ? SnagFolders.filename(destination.path,data.downFileName || data.name || data.title) : data.downFileName;
        const result = await saveCapturedFile(data, { useParser:true, editCommand: args => prompt(i18n.confirm,args), notify:say,
            filename,saveAs:destination.saveAs });
        if (result.id != null || result.handedOff) {
            const entry = result.id != null ? {downloadHistory:'associate',fileId:result.id} :
                {downloadHistory:'record',state:'handedOff',filename};
            chrome.runtime.sendMessage({...entry,...origin}).catch(() => {});
        }
        if (epoch !== generation) return;
        if (result.id != null) {
            downloads.set(result.id, { track, epoch,destination,group });
            outcomes.set(track.key,{ text:i18n.sideDownloading, pending:true, fileId:result.id });
            const [item] = await chrome.downloads.search({ id:result.id });
            if (item) downloadState(result.id,item.state,item.error);
        } else if (result.handedOff) {
            outcomes.set(track.key,{ text:i18n.sideHandedOff, tabId:result.tabId });
        } else outcomes.delete(track.key);
    } catch (error) {
        if (epoch === generation) outcomes.set(track.key,{ text:i18n.sideInterrupted });
        throw error;
    } finally {
        scheduleRender();
    }
}
function downloadState(id,state,error) {
    const job = downloads.get(id);
    if (!job || !["complete","interrupted"].includes(state)) return;
    downloads.delete(id);
    if (job.epoch !== generation) return;
    const { track } = job;
    if (state === 'interrupted' && error === 'USER_CANCELED') {
        outcomes.delete(track.key);
    } else if (!G.disableInternalDownloader && (track.record.requestId || job.group?.kind==='image') && /^(SERVER_|NETWORK_FAILED)/.test(error || "")) {
        startMedia(job.group || {key:track.key,kind:track.kind,tracks:[track]},'full',null,job.destination,id).then(() => {
            if (job.epoch === generation) outcomes.delete(track.key);
        }).catch(() => {
            if (job.epoch === generation) outcomes.set(track.key,{ text:i18n.sideInterrupted });
        }).finally(scheduleRender);
    } else {
        outcomes.set(track.key,state === "complete" ? { fileId:id } : { text:i18n.sideInterrupted });
        if (state === "complete") chrome.downloads.search({id}).then(([item]) => {
            const outcome = outcomes.get(track.key);
            if (!item || job.epoch !== generation || outcome?.fileId !== id) return;
            outcome.result = {size:item.fileSize,ext:SnagFormat.extension({name:item.filename,type:item.mime})};
            scheduleRender();
        }).catch(() => {});
    }
    scheduleRender();
}
chrome.downloads.onChanged.addListener(event => downloadState(event.id,event.state?.current,event.error?.current));
chrome.runtime.onMessage.addListener(message => {
    if (message.Message === "sidebarSegmentTransfer" && message.tabId === tabId && enabled && !blocked) {
        SnagFormat.rememberTransfer(transfers,message.sample);
        scheduleRender();
    }
    if (message.Message === "popupAddData" && message.data?.tabId === tabId) {
        if (message.removed) {
            const old = message.removed;
            const key = (old.frameId ?? "?") + ":" + resourceAddress(old.url);
            if (records.get(key)?.requestId === old.requestId) records.delete(key);
        }
        addRecord(message.data);
        scheduleRender();
    }
});
chrome.tabs.onActivated.addListener(info => {
    if (!fixedTab && info.windowId === windowId && info.tabId !== tabId) refreshTab(info.tabId);
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
    if (change.title === undefined) return;
    setTabTitle(id,(id === tabId && !videoRoute?.bangumi && currentVideo?.title) || change.title || tab.url || i18n.currentPage);
});
chrome.webNavigation.onCommitted.addListener(event => {
    if (event.tabId === tabId && event.frameId === 0) refreshTab(tabId);
});
function playbackNavigation(event) {
    if (event.tabId !== tabId || event.frameId !== 0) return;
    sourcePageUrl = event.url;
    if (SnagBili.route(event.url)?.key !== videoRoute?.key || BiliCatalog.route(event.url)?.key !== batchRoute?.key ||
        SnagPlayer.youtubeId(event.url) !== watchId) refreshTab(tabId,event.url);
}
chrome.webNavigation.onHistoryStateUpdated.addListener(playbackNavigation);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(playbackNavigation);
chrome.webNavigation.onDOMContentLoaded.addListener(event => {
    if (event.tabId === tabId && !loading) connectFrame(event,generation);
});
chrome.storage.onChanged.addListener((changes,area) => {
    if (area === "sync" && (changes.enable || changes.blockUrl || changes.blockUrlWhite) && tabId) refreshTab(tabId);
    else if (area === 'sync' && (changes.TitleName || changes.downFileName || changes.reverse)) scheduleRender();
});
window.addEventListener("pagehide",() => {
    imageDimensions([]);
    for (const row of rows.values()) {
        row.node.querySelector('.thumb').stopImage?.();
        row.stopPreview?.();
    }
    for (const frame of frames.values()) frame.port.disconnect();
});

for (const type of ["all","video","image","audio","other"]) {
    const button = el("button");
    button.dataset.filter = type;
    button.append(i18n(types[type]) + " ",el("span",null,"filter-count"));
    button.onclick = () => selectFilter(type);
    filterButtons.set(type,button);
    $id("filters").append(button);
}
$id("filters").setAttribute("aria-label",i18n.filter);
const moreMenu = $id("more");
moreMenu.addEventListener("keydown",event => {
    if (event.key !== "Escape" || !moreMenu.open) return;
    event.stopPropagation();
    moreMenu.open = false;
    moreMenu.querySelector("summary").focus();
});
moreMenu.addEventListener("focusout",event => { if (!moreMenu.contains(event.relatedTarget)) moreMenu.open = false; });
document.addEventListener("pointerdown",event => { if (!moreMenu.contains(event.target)) moreMenu.open = false; });
$id("scope").onfocus = () => tabOptions().catch(() => {});
$id("scope").onchange = async event => {
    const id = Number(event.target.value);
    await chrome.tabs.update(id,{ active:true });
    if (id !== tabId) await refreshTab(id);
};
$id("back").onclick = () => selectFilter(filter);
$id("rescan").onclick = rescan;
$id("reload-page").onclick = async () => {
    const epoch = generation;
    try { await chrome.tabs.reload(tabId); }
    catch { if (epoch === generation) say(i18n.sideScanFailed); }
};
$id("pick").onclick = async () => {
    if (picking) { stopPicker(); say(); render(); return; }
    const epoch = generation;
    await chrome.tabs.update(tabId,{ active:true });
    if (epoch !== generation) return;
    picking = true;
    for (const frame of frames.values()) frame.port.postMessage({ type:"pick",active:true,kind:filter });
    say(i18n.sidePickHint);
    render();
};
document.addEventListener("keydown",event => {
    if (event.key === "Escape" && picking) { stopPicker(); say(); render(); }
});
// Resolve the destination before confirmation. Browsers can destroy the sidebar immediately
// after the click, including while an IndexedDB read or an inferred-original check is pending.
let batchFolder, folderRevision = 0;
async function prepareBatchFolder() {
    const revision = ++folderRevision;
    const prior = batchFolder;
    batchFolder = null;
    if (prior?.ticket && !prior.uses) SnagFolders.takeTicket(prior.ticket).catch(() => {});
    try {
        const config = await SnagFolders.settings();
        let ticket, granted;
        if (config.mode === 'local' && config.handle) {
            granted = await SnagFolders.permission(config.handle);
            ticket = await SnagFolders.issueTicket(config.handle);
        }
        if (revision !== folderRevision) {
            if (ticket) await SnagFolders.takeTicket(ticket);
            return;
        }
        batchFolder = {config,ticket,granted,uses:0,created:Date.now()};
        updateBatch();
    } catch (error) { if (multi && revision === folderRevision) say(error.message); }
}
new BroadcastChannel('snag-folder-settings').onmessage = prepareBatchFolder;
window.addEventListener('pagehide',() => {
    if (batchFolder?.ticket && !batchFolder.uses) SnagFolders.takeTicket(batchFolder.ticket).catch(() => {});
});
prepareBatchFolder();
$id("multi").onclick = () => { multi = !multi; selections.clear(); render(); };
for (const [id,label] of [['image-sort','imageSort'],['image-min','imageAnySize'],['image-format','imageAnyFormat']]) {
    $id(id).setAttribute('aria-label',i18n(label));
    $id(id).onchange=()=>{
        if (id !== 'image-sort') limit=45;
        render();
    };
}
for (const format of SidebarImages.formats)
    $id('image-format').add(new Option(format,format));
$id('image-layout').onclick=()=>{ imageGrid=!imageGrid; render(); };
$id('small-images').ontoggle=()=>{
    if (filter !== 'image' && !$id('small-images').open) for (const g of groups) if (g.noise) selections.delete(g.key);
    scheduleRender();
};
$id("select-all").onchange = event => {
    if (filter !== 'image') selections.clear();
    for (const group of selectableGroups()) {
        if (event.target.checked) selections.add(group.key);
        else selections.delete(group.key);
    }
    render();
};
$id("copy-selected").onclick = () => copyTracks(selectedGroups().map(choice));
$id("save-selected").onclick = async () => {
    const selected = selectedGroups();
    if (!selected.length) return;
    const epoch = generation, fileView = filter === 'other';
    if (!batchFolder || batchFolder.ticket && Date.now()-batchFolder.created >= 23*3600000) await prepareBatchFolder();
    const folder = batchFolder;
    if (!folder || epoch !== generation) return;
    const images = selected.filter(g=>g.kind === 'image'), others = selected.filter(g=>g.kind !== 'image');
    const queuedFiles = fileView ? others : others.filter(isPageAttachment);
    const remaining = fileView ? [] : others.filter(g=>!isPageAttachment(g));
    const batchTitle = $id('scope').selectedOptions[0]?.text || i18n.sideImages;
    const subfolder = fileView ? fileFolder() :
        !others.length && $id('image-folder').checked && (SnagFolders.component(batchTitle) || i18n.sideImages);
    const request = images.length && {imageBatch:crypto.randomUUID(),tabId,windowId,sourceUrl:sourcePageUrl,
        sourceIncognito:sourcePagePrivate,batchTitle,items:imageBatchItems(images,!others.length && $id('image-number').checked)};
    async function save() {
        folder.uses++;
        try {
            let target = {path:folder.config.relative || '',saveAs:false};
            if (folder.config.mode === 'local') {
                const answer = folder.granted ? 'local' : await folderChoice(folder.config.handle);
                if (answer === 'local') target = {ticket:folder.ticket,saveAs:false};
                else if (answer === 'browser') target = {path:'',saveAs:false};
                else return;
            }
            if (epoch !== generation) return;
            if (subfolder) target.path = [target.path,subfolder].filter(Boolean).join('/');
            const [files,photos] = await Promise.allSettled([
                queuedFiles.length && startAttachmentBatch(queuedFiles,target),
                request && mediaCommand('imageBatchStart',{request:{...request,destination:target}})
            ]);
            if (files.status === 'rejected') say(files.reason.message);
            if (photos.status === 'rejected') say(photos.reason.message);
            if (photos.status === 'fulfilled') {
                const receipt = photos.value;
                if (receipt?.needsPermission) {
                    folder.granted = false;
                    const answer = await folderChoice(folder.config.handle);
                    if (answer !== 'local' && answer !== 'browser') return;
                    await mediaCommand('imageBatchRetry',{id:request.imageBatch,keys:receipt.keys,browserFallback:answer === 'browser'});
                    if (answer === 'browser') target = {path:'',saveAs:false};
                }
            }
            for (const group of remaining) {
                if (epoch !== generation) break;
                try { await downloadGroup(group,target); } catch (error) { say(error.message); }
            }
        } catch (error) { say(error.message); }
        finally {
            folder.uses--;
            if (folder.ticket && !folder.uses && folder !== batchFolder) SnagFolders.takeTicket(folder.ticket).catch(() => {});
        }
    }
    if (selected.length<10) return save();
    const dialog=$id('batch-confirm');
    dialog.querySelector('p').textContent=i18n("confirmDownload",[String(selected.length)]);
    dialog.querySelector('form').onsubmit=event=>{
        if (event.submitter?.value==='save' && epoch===generation) save();
    };
    dialog.onclose=()=>{ dialog.querySelector('form').onsubmit=null; };
    dialog.showModal();
};
$id("segments").ontoggle = () => {
    if (!$id("segments").open) for (const group of visible) {
        if (group.rawSegment) selections.delete(group.key);
    }
    scheduleRender();
};
$id("load-more").onclick = () => { limit += 45; render(); };
$id("settings").onclick = () => { $id("more").open = false; chrome.runtime.openOptionsPage(); };
function loadPlayback() {
    const frame = $id("sidebar-playback");
    const src = "playback.html?view=sidebar&tabId=" + (tabId || 0);
    if (frame.getAttribute("src") !== src) frame.src = src;
}
$id("tools").onclick = () => {
    stopPicker();
    for (const player of document.querySelectorAll(".details video,.details audio")) player.pause();
    $id("more").open = false;
    $id("playback-view").hidden = false;
    document.body.classList.add("playback-open");
    $id("sidebar-playback").title = i18n.playbackTitle;
    loadPlayback();
    $id("back-to-resources").focus();
};
$id("back-to-resources").onclick = () => {
    $id("playback-view").hidden = true;
    $id("sidebar-playback").removeAttribute("src");
    document.body.classList.remove("playback-open");
    render();
    $id("more").querySelector("summary").focus({preventScroll:true});
};
$id("help").ontoggle = async () => {
    if (!$id("help").open) return;
    const state = await chrome.runtime.sendMessage({ Message:"getButtonState",tabId });
    for (const button of document.querySelectorAll("[data-script]")) {
        const script = G.scriptList.get(button.dataset.script);
        button.textContent = state?.[script.key] ? script.off : script.name;
    }
};
for (const button of document.querySelectorAll("[data-script]")) {
    button.onclick = () => chrome.runtime.sendMessage({ Message:"script", tabId, script:button.dataset.script });
}
awaitG(async () => {
    const [tab] = await chrome.tabs.query({ active:true,currentWindow:true });
    windowId = tab?.windowId;
    await mediaCommand('historySnapshot').then(receiveMediaSnapshot).catch(() => {});
    if (fixedTab || tab?.id) await refreshTab(fixedTab || tab.id);
});
