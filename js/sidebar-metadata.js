"use strict";

function bytes(value) {
    if (!Number.isFinite(value) || value < 0) return "";
    const units = ["B","KB","MB","GB","TB"];
    const index = value < 1024 ? 0 : Math.min(units.length - 1,Math.floor(Math.log(value) / Math.log(1024)));
    const amount = value / 1024 ** index;
    return Number(amount.toFixed(index ? 1 : 0)) + " " + units[index];
}

function bitrateAmount(bitrate,duration) {
    if (!(bitrate > 0 && duration > 0)) return;
    const value = Math.round(bitrate * duration / 8);
    if (Number.isSafeInteger(value) && value > 0) return {value,estimated:true};
}

function trackAmount(track,duration) {
    if (track.record && (isM3U8(track.record) || isMPD(track.record))) {
        if (track.partSize && (!track.partSize.estimated || !track.bitrate)) return track.partSize;
        return bitrateAmount(track.bitrate,track.duration || duration);
    }
    const captured = Number(track.record?.size);
    const exact = Number.isSafeInteger(captured) && captured > 0 ? captured : Number(track.size);
    if (Number.isSafeInteger(exact) && exact > 0) return {value:exact,estimated:false};
    return bitrateAmount(track.bitrate,track.duration || duration);
}

function sizeText(amount) {
    return !amount ? "" : amount.estimated ? i18n("sideEstimatedSize",bytes(amount.value)) : bytes(amount.value);
}

function segmentSize(track,duration) {
    const pictures = (track.videoVersions || []).map(version => {
        const total = bitrateAmount(version.totalBitrate,duration);
        return {value:total?.value || trackAmount(version,duration)?.value,includesAudio:!!total || version.includesAudio};
    });
    if (!pictures.length || pictures.some(t => !t.value)) return {text:""};
    const sounds = track.audioVersions || [];
    const soundBytes = sounds.map(t => trackAmount(t,duration)?.value);
    const paired = soundBytes.length > 0 && soundBytes.every(n => n > 0);
    const includesSound = pictures.every(t => t.includesAudio || paired);
    // A playlist's aggregate bandwidth already includes the associated audio.
    // With a mix of combined and picture-only rates a single range would be misleading.
    if (!includesSound && pictures.some(t => t.includesAudio)) return {text:""};
    const lowAudio = paired ? Math.min(...soundBytes) : 0, highAudio = paired ? Math.max(...soundBytes) : 0;
    const low = bytes(Math.min(...pictures.map(t => t.value + (t.includesAudio ? 0 : lowAudio))));
    const high = bytes(Math.max(...pictures.map(t => t.value + (t.includesAudio ? 0 : highAudio))));
    let value = low;
    if (low !== high) {
        const [number,unit] = low.split(" ");
        value = (high.endsWith(" " + unit) ? number : low) + "–" + high;
    }
    return {text:i18n("sideEstimatedSize",value),pictureOnly:!includesSound};
}

function downloadSize(group,track,duration) {
    if (track.segments) return segmentSize(track,duration);
    const total = track.totalSize || bitrateAmount(track.totalBitrate,track.duration || duration);
    if (total) return {text:sizeText(total)};
    const amount = trackAmount(track,duration), split = usesSeparateAudio(group,track);
    if (split && amount) {
        const sound = defaultAudioTrack(group);
        const audio = sound && trackAmount(sound,duration);
        if (audio && Number.isSafeInteger(amount.value + audio.value))
            return {text:i18n("sideEstimatedSize",bytes(amount.value + audio.value))};
    }
    return {text:sizeText(amount),pictureOnly:split || track.pictureOnly};
}

function encodingStats(track,duration) {
    const versions = track.videoVersions || [];
    const shared = field => versions.length && versions.every(t => t[field] === versions[0][field]) && versions[0][field];
    const fps = track.fps || track.segments?.fps || shared("fps");
    const bitrate = track.bitrate || shared("bitrate");
    const rate = bitrate || (track.rendition && duration > 0 ? 8 * track.record.size / duration : 0);
    const speed = rate >= 1000000 ? (rate / 1000000).toFixed(1) + " Mbps" : rate > 0 ? Math.round(rate / 1000) + " kbps" : "";
    return [fps && Number(Number(fps).toFixed(2)) + " fps",speed && (bitrate ? speed : "≈" + speed)].filter(Boolean);
}

function qualityLabel(group,track,duration,siteTier) {
    const codec = track.codec || (track.segments ? i18n.sideAutomatic : "");
    const label = siteTier || track.label;
    const name = label || codec || (track.rendition ? i18n(types[track.kind]) + " " + track.rendition : track.record.name);
    const size = cardMetadata(group,track,duration).size;
    return [name,label && codec,size !== "—" && size,
        ...encodingStats(track,duration)].filter(Boolean).join(" · ");
}

function cardMetadata(group,track,duration) {
    const record = track.record, media = group.kind === "video" || group.kind === "audio";
    const mode = mainDownloadMode(group,track);
    const saved = mediaJobs.findLast(j => j.tabId === tabId && j.key === track.key && j.mode === mode && !j.clip && j.state === "done" &&
        j.result && (mode !== 'mkv' || BiliTracks.matches(group,j.trackOptions)))?.result ||
        (mode !== 'mkv' && outcomes.get(track.key)?.result);
    const ext = (isPageAttachment(group) && SnagFormat.attachmentExtension(group.point.linkFile || {})) || SnagFormat.extension(record);
    let format = isM3U8(record) ? "HLS" : isMPD(record) ? "DASH" : ext.toUpperCase();
    const amount = downloadSize(group,track,duration);
    let size = amount.text, sizeLabel = amount.pictureOnly ? i18n.sidePictureSize : i18n.sideCardSize, formatLabel = i18n.sideCardFormat;
    let codec = track.codec || SnagFormat.codec(record.codecs || record.type,group.kind), codecLabel = i18n.sideCodec;
    if (mode === 'gif') {
        format = 'GIF';
        formatLabel = i18n.sideExpectedFormat;
        sizeLabel = i18n.mediaMp4Size;
    } else if (mode === 'mkv') {
        format = 'MKV';
        formatLabel = i18n.sideExpectedFormat;
    } else if (track.segments) {
        format = "MP4";
        formatLabel = i18n.sideExpectedFormat;
        const versions = track.videoVersions || [];
        if (!codec && versions.length && versions[0].codec && versions.every(v => v.codec === versions[0].codec)) {
            codec = versions[0].codec;
            codecLabel = i18n.sideExpectedCodec;
        }
    }
    const sizeBeforeSave = saved && size;
    if (saved) {
        if (saved.ext) { format = saved.ext.toUpperCase(); formatLabel = i18n.sideSavedFormat; }
        if (Number.isFinite(saved.size) && saved.size >= 0) { size = bytes(saved.size); sizeLabel = i18n.sideCardSize; }
        if (saved.codec) { codec = saved.codec; codecLabel = i18n.sideCodec; }
    }
    const kind = group.kind === "other" ? (/^(pdf|docx?|xlsx?|pptx?|od[tpfs]|epub|rtf|txt|csv)$/.test(ext) ? i18n.sideDocument : i18n.sideGenericFile) : i18n(types[group.kind]);
    return {format:format || "—",formatLabel,size:size || "—",sizeBeforeSave,sizeLabel,codec:codec || "—",codecLabel,
        kind:mode === 'gif' ? i18n.mediaXGif : kind,media,gif:mode === 'gif'};
}

function showFileMetadata(row,track,quality,duration,split,paired) {
    const {group,node} = row, point = group.point;
    const data = cardMetadata(group,track,duration);
    const dimensions = track.image?.width && track.image.height && track.image.width + " × " + track.image.height;
    const clock = data.media && duration > 0 && (data.gif ? MediaClip.clock(Math.round(duration*100)/100) : secToTime(duration));
    const context = [data.kind,clock,dimensions];
    node.querySelector(".resource-context").textContent = context.filter(Boolean).join(" · ");
    if (row.imageSummary && filter==="image") {
        const facts=SidebarImages.facts(track);
        if (group.originals?.length) facts.push(i18n.imageOriginalAvailable);
        if (row.imageSummary.textContent!==facts.join(" ")) {
            row.imageSummary.replaceChildren();
            for (const fact of facts) {
                if (row.imageSummary.hasChildNodes()) row.imageSummary.append(" ");
                row.imageSummary.append(el("span",fact));
            }
        }
    }
    if (track.image && data.formatLabel!==i18n.sideSavedFormat) { data.format=track.image.format || '—'; data.size=track.image.size ? bytes(track.image.size) : '—'; }
    node.querySelector(".codec-field").hidden = !data.media || data.gif;
    const options = node.querySelector(".encoding-options"), fixed = node.querySelector(".codec-value");
    const size = node.querySelector(".file-size");
    size.dataset.beforeSave = data.sizeBeforeSave || "";
    size.title = size.firstElementChild.textContent = data.size;
    for (const [selector,value] of [['.format-label',data.formatLabel],['.file-format',data.format],
        ['.size-label',data.sizeLabel],['.codec-label',options.hidden ? data.codecLabel : i18n.sideCodec]]) {
        const field = node.querySelector(selector); field.title = field.textContent = value;
    }
    if (!options.hidden && !track.codec && track.segments && data.codec !== "—" && data.codecLabel === i18n.sideCodec)
        options.querySelector(".encoding-current").textContent = data.codec;
    fixed.hidden = !options.hidden;
    fixed.title = fixed.textContent = data.codec;
    const tier = node.querySelector(".quality-tier"), value = node.querySelector(".quality-value");
    value.textContent = quality || track.label || (group.kind === "video" && SnagPlayer.playbackQuality(point) ? "—" : "");
    value.hidden = !tier.hidden;
    node.querySelector(".tier-field").hidden = tier.hidden && !value.textContent;
    const version = node.querySelector(".version-field");
    version.hidden = node.querySelector(".quality").hidden;
    const note = node.querySelector(".track-note");
    note.textContent = group.rawSegment ? i18n.sideSegment : split && !paired ? i18n.noAudio : "";
    note.hidden = !note.textContent;
    node.querySelector(".variant-controls").hidden = node.querySelector(".tier-field").hidden && version.hidden && note.hidden;
    return data;
}
