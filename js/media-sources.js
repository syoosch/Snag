'use strict';

const MediaSources = (() => {
    function address(value, base) {
        const url = new URL(value,base);
        if (!/^https?:$/.test(url.protocol)) throw new Error('mediaSourceFailed');
        url.hash = '';
        return url.href;
    }
    function originReferrer(from,to,policy) {
        if (!/^https?:\/\//i.test(from) || !/^https?:\/\//i.test(to) || ['no-referrer','never'].includes(policy)) return;
        try {
            const source = new URL(from), target = new URL(to);
            if (source.protocol === 'https:' && target.protocol === 'http:' || policy === 'same-origin' && source.origin !== target.origin) return;
            return source.origin + '/';
        } catch { return; }
    }
    // An identity for comparing manifest revisions. Requests always use the verbatim URI from an observation or manifest.
    function revisionKey(value) {
        const url = new URL(value);
        for (const name of [...url.searchParams.keys()]) {
            if (/^(?:auth_key|token|sig|sign|signature|hash|md5|expires?|exp|ttl|validfrom|validto|hdnts|hdnea|st|wssecret|wstime|policy|key-pair-id|x-amz-(?:signature|date|expires|credential|security-token))$/i.test(name)) url.searchParams.delete(name);
        }
        return url.href;
    }
    // Used only to compare parsed references. Keep content selectors even on endpoints that serve every film at one path.
    function contentPath(value) {
        const url = new URL(value);
        const selectors = new URLSearchParams();
        for (const [name,v] of url.searchParams) {
            if (/^(?:id|v|video|videoid|cid|p|lang|language|quality|format|codec|track|audio|rendition|part|segment|seq|range|start|end|bitrate|resolution)$/i.test(name)) selectors.append(name,v);
        }
        selectors.sort();
        return url.origin + url.pathname + (selectors.size ? '?' + selectors : '');
    }
    function referenceLayout(children,audio,parts) {
        if (!children.length && !audio.length && !parts.length) return;
        return JSON.stringify([children.map(contentPath),audio.map(contentPath),parts.map(p =>
            p.range ? [contentPath(p.url),p.range.offset,p.range.length] : contentPath(p.url))]);
    }
    function hlsReferences(list,base) {
        const children = list.variants.map(v => v.url);
        const audio = list.audio.filter(a => a.URI && a.TYPE === 'AUDIO').map(a => address(a.URI,base));
        return {children,audio,layout:referenceLayout(children,audio,list.parts)};
    }
    function attributes(line) {
        const result = {};
        for (const [,key,value] of line.matchAll(/([\w-]+)=("[^"]*"|[^,]*)/g)) result[key] = value.replace(/^"|"$/g,'');
        return result;
    }
    function inlineKey(url) {
        const match = /^data:[^,]*;base64,([a-z0-9+/]{22}(?:==)?)$/i.exec(url);
        if (!match) throw new Error('mediaBadFile');
        return Uint8Array.from(atob(match[1]),c => c.charCodeAt(0));
    }
    function hlsKey(line,base) {
        const {METHOD,URI,KEYFORMAT,IV} = attributes(line);
        if (METHOD === 'NONE') return null;
        if (METHOD !== 'AES-128' || !URI?.trim() || (KEYFORMAT !== undefined && KEYFORMAT !== 'identity')) throw new Error('mediaProtected');
        if (IV !== undefined && !/^0x[0-9a-f]{1,32}$/i.test(IV)) throw new Error('mediaBadFile');
        let url;
        if (/^data:/i.test(URI)) {
            inlineKey(URI);
            url = URI;
        } else {
            try { url = address(URI,base); } catch { throw new Error('mediaBadFile'); }
        }
        return {url,iv:IV?.slice(2).padStart(32,'0')};
    }
    function hls(text, base) {
        const variants = [], audio = [], parts = [];
        let variant, range, end = 0, previous, init, partDuration;
        let key = null, sequence = 0, declaredSequence = false, hasMedia = false;
        let ended = false, clipTimelineUnsafe = false, programStart, clock, elapsed = 0;
        function part(uri, bytes) {
            const url = address(uri,base);
            if (bytes == null) return {url};
            if (!/^\d+(?:@\d+)?$/.test(bytes)) throw new Error('mediaBadFile');
            const [length,start] = bytes.split('@').map(Number);
            const offset = start ?? (url === previous ? end : 0);
            if (!Number.isSafeInteger(offset + length) || length < 1) throw new Error('mediaBadFile');
            previous = url; end = offset + length;
            return {url,range:{offset,length}};
        }
        if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('mediaBadFile');
        for (const raw of text.split(/\r?\n/)) {
            const line = raw.trim();
            if (!line) continue;
            if (line.startsWith('#EXT-X-STREAM-INF:')) variant = attributes(line);
            else if (line.startsWith('#EXT-X-MEDIA:')) audio.push(attributes(line));
            else if (line === '#EXT-X-ENDLIST') ended = true;
            else if (line === '#EXT-X-DISCONTINUITY' || line === '#EXT-X-GAP') clipTimelineUnsafe = true;
            else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) clock = Date.parse(line.slice(25));
            else if (line.startsWith('#EXTINF:')) partDuration = Number(line.slice(8).split(',',1)[0]);
            else if (line.startsWith('#EXT-X-BYTERANGE:')) range = line.slice(17);
            else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                const value = line.slice('#EXT-X-MEDIA-SEQUENCE:'.length);
                sequence = Number(value);
                if (declaredSequence || hasMedia || !/^\d+$/.test(value) || !Number.isSafeInteger(sequence)) throw new Error('mediaBadFile');
                declaredSequence = true;
            } else if (line.startsWith('#EXT-X-KEY:')) key = hlsKey(line,base);
            else if (line.startsWith('#EXT-X-SESSION-KEY:')) hlsKey(line,base);
            else if (line.startsWith('#EXT-X-MAP:')) {
                const map = attributes(line);
                if (key && !key.iv) throw new Error('mediaBadFile');
                const identity = JSON.stringify([map.URI,map.BYTERANGE,key]);
                if (init !== identity) {
                    const header = part(map.URI,map.BYTERANGE);
                    header.init = true;
                    if (key) header.key = key;
                    parts.push(header);
                    init = identity;
                }
            } else if (line[0] !== '#') {
                if (variant) { variants.push({...variant,url:address(line,base)}); variant = null; }
                else {
                    if (!Number.isSafeInteger(sequence)) throw new Error('mediaBadFile');
                    const media = part(line,range);
                    media.duration = Number.isFinite(partDuration) && partDuration > 0 ? partDuration : 0;
                    if (Number.isFinite(clock)) {
                        const start = clock - Math.round(elapsed*1000);
                        if (programStart === undefined) programStart = start;
                        else if (Math.abs(start-programStart) > 100) clipTimelineUnsafe = true;
                    }
                    clock = undefined;
                    elapsed += media.duration;
                    partDuration = undefined;
                    if (key) media.key = key.iv ? key : {...key,iv:sequence.toString(16).padStart(32,'0')};
                    parts.push(media);
                    range = null;
                    hasMedia = true;
                    sequence++;
                }
            }
        }
        if (!variants.length && !ended) throw new Error('mediaLive');
        const duration = parts.every(p => p.init || p.duration > 0) ? parts.reduce((sum,p) => sum + (p.duration || 0),0) : 0;
        return {variants,audio,parts,ext:init ? 'mp4' : 'ts',duration,clipTimelineUnsafe,programStart};
    }
    function rangeSize(parts) {
        if (!parts.length || !parts.every(p => Number.isSafeInteger(p.range?.length) && p.range.length > 0)) return;
        const bytes = parts.reduce((sum,p) => sum + p.range.length,0);
        if (Number.isSafeInteger(bytes)) return bytes;
    }
    function hlsAudio(tracks,groupId) {
        const renditions = tracks.filter(a => a.TYPE === 'AUDIO' && groupId && a['GROUP-ID'] === groupId && a.URI);
        return renditions.find(a => a.DEFAULT === 'YES') || renditions[0];
    }
    async function hlsTracks(file, mode, read, wasRequested, clip, level = 0) {
        if (level > 4) throw new Error('mediaBadFile');
        const {text,url} = await read(file);
        const list = hls(text,url);
        if (!list.variants.length) {
            if (!list.parts.length) throw new Error('mediaBadFile');
            return [{...file,parts:list.parts,ext:list.ext,remux:true,clipTimelineUnsafe:list.clipTimelineUnsafe,programStart:list.programStart}];
        }
        const variants = [...list.variants].sort((a,b) => Number(b.BANDWIDTH) - Number(a.BANDWIDTH));
        const wanted = file.quality || (file.playbackHeight && {height:file.playbackHeight});
        const matching = wanted ? variants.filter(v => {
            const [w,h] = (v.RESOLUTION || '').split('x').map(Number);
            return (!wanted.height || matchesQuality(wanted,w,h,v['FRAME-RATE'])) && matchesCodec(wanted,v.CODECS);
        }) : [];
        // Explicit quality is binding. Decoded dimensions and actual child requests are hints for an automatic selection.
        const candidates = file.quality || matching.length ? matching : variants;
        const observed = !file.quality && candidates.find(v => wasRequested(v.url));
        // A generic master can list multiple files with identical dimensions and codec.
        let variant = observed || candidates[0];
        if (file.quality?.url) {
            variant = candidates.find(v => v.url === file.quality.url);
            if (!variant) {
                const key = revisionKey(file.quality.url);
                const updated = candidates.filter(v => revisionKey(v.url) === key);
                if (updated.length === 1) variant = updated[0];
                if (!updated.length && file.quality.masterLayout && file.quality.masterLayout === hlsReferences(list,url).layout) {
                    const path = contentPath(file.quality.url);
                    const samePath = candidates.filter(v => contentPath(v.url) === path);
                    if (samePath.length === 1) variant = samePath[0];
                }
            }
        }
        if (!variant) throw new Error('mediaSegmentQuality');
        const chosen = hlsAudio(list.audio,variant.AUDIO);
        const branch = (source,kind) => hlsTracks({...file,url:source,quality:file.quality?.url ? undefined : file.quality,
            kind:kind === 'audio' ? 'audio' : file.kind},kind,read,wasRequested,clip,level + 1);
        if (mode === 'audio' && chosen) {
            const sound = await branch(address(chosen.URI,url),'audio');
            if (clip && sound.length===1 && Number.isFinite(sound[0].programStart) && !sound[0].clipTimelineUnsafe) {
                // An audio rendition can start later than its video. The companion
                // playlist supplies its wall clock without fetching any video bytes.
                const [picture] = await branch(variant.url,'video').catch(()=>[]);
                if (Number.isFinite(picture?.programStart) && !picture.clipTimelineUnsafe) {
                    sound[0].programOrigin = Math.min(picture.programStart,sound[0].programStart);
                }
            }
            return sound;
        }
        const video = await branch(variant.url,mode);
        if (mode === 'full' && chosen) video.push(...await branch(address(chosen.URI,url),'audio'));
        return video;
    }
    function dashTrack(file,playlist) {
        const segments = playlist?.segments || [];
        if (!segments.length && !playlist?.sidx) throw new Error('mediaBadFile');
        const parts = [];
        let lastInit;
        const part = segment => ({url:address(segment.resolvedUri || segment.uri,file.url),range:segment.byterange});
        for (const s of segments) {
            if (s.key || s.contentProtection) throw new Error('mediaProtected');
            // mpd-parser also supplies a map with an empty URI and no range when
            // the representation has no initialization segment.
            const init = (s.map?.uri || s.map?.byterange) && JSON.stringify([s.map.resolvedUri,s.map.byterange]);
            if (init && init !== lastInit) { parts.push({...part(s.map),init:true}); lastInit = init; }
            parts.push({...part(s),duration:s.duration,presentationTime:s.presentationTime});
        }
        const track = {...file,parts,ext:'mp4',remux:true};
        if (!segments.length) {
            const index = part(playlist.sidx);
            track.url = index.url;
            parts.push({url:index.url});
            const map = playlist.sidx.map;
            if (map?.byterange && part(map).url === index.url) {
                track.indexRange = index.range;
                track.initRange = map.byterange;
            }
        }
        return track;
    }
    function matchesQuality(expected,w,h,rate) {
        if (Math.min(Number(w),Number(h)) !== expected.height) return false;
        const [num,den = 1] = String(rate || 0).split('/').map(Number);
        const fps = num / den;
        return !expected.fps || !fps || Math.abs(expected.fps - fps) <= 0.6;
    }
    function matchesCodec(expected,codecs) {
        return !expected.codec || SnagFormat.codec(codecs,'video') === expected.codec;
    }
    function dashDocument(text) {
        const xml = new DOMParser().parseFromString(text,'application/xml');
        if (xml.querySelector('parsererror') || xml.documentElement.localName !== 'MPD') throw new Error('mediaBadFile');
        if (xml.getElementsByTagNameNS('*','ContentProtection').length) throw new Error('mediaProtected');
        if (xml.documentElement.getAttribute('type') === 'dynamic') throw new Error('mediaLive');
        return xml;
    }
    // Inspect only references already present in the document. Never expand a DASH timeline to find a player.
    function playlistReferences(text,url,format) {
        if (format === 'hls') {
            const list = hls(text,url);
            const refs = hlsReferences(list,url);
            const streamLeaf = !refs.children.length && !list.variants.length && list.parts.some(p => !p.init);
            return {...refs,variants:hlsVariants(list,url),parts:new Set(list.parts.map(p => p.url)),duration:list.duration,
                pictureOnly:streamLeaf && refs.audio.length > 0 && list.audio.every(a => a.TYPE !== 'AUDIO' || a.URI),
                streamLeaf,mediaParts:streamLeaf ? list.parts : undefined,rangeBytes:streamLeaf ? rangeSize(list.parts) : undefined};
        }
        const xml = dashDocument(text), root = xml.documentElement;
        const duration = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(root.getAttribute('mediaPresentationDuration') || '');
        const parts = new Set(), templates = [], references = [], baseUrls = new WeakMap();
        function elementBase(parent) {
            if (!parent) return url;
            if (!baseUrls.has(parent)) {
                const inherited = elementBase(parent.parentElement);
                const base = [...parent.children].find(c => c.localName === 'BaseURL')?.textContent.trim();
                baseUrls.set(parent,base ? address(base,inherited) : inherited);
            }
            return baseUrls.get(parent);
        }
        let hasTemplate = false;
        for (const node of root.querySelectorAll('Initialization,SegmentURL[media],SegmentTemplate[media]')) {
            if (node.localName === 'Initialization') {
                const base = elementBase(node.parentElement);
                references.push(['init',contentPath(address(node.getAttribute('sourceURL') || base,base)),node.getAttribute('range')]);
                continue;
            }
            const media = address(node.getAttribute('media'),elementBase(node.parentElement));
            if (node.localName === 'SegmentURL') {
                parts.add(media);
                references.push(['media',contentPath(media),node.getAttribute('mediaRange')]);
            } else {
                hasTemplate = true;
                const tokens = media.split(/(\$(?:Number|Time|Bandwidth|RepresentationID)(?:%0\d+d)?\$)/);
                if (tokens.length > 9 || templates.length >= 64) continue;
                const pattern = tokens.map((s,i) => i % 2 ? (s === '$RepresentationID$' ? '[^/?#]{1,160}' : '[0-9]{1,24}') :
                    s.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&'));
                templates.push(new RegExp('^'+pattern.join('')+'$'));
            }
        }
        // A template can establish a hit, but doesn't enumerate the media sequence needed to prove two revisions equivalent.
        return {children:[],audio:[],parts,templates,layout:parts.size && !hasTemplate ? JSON.stringify(references) : undefined,variants:dashVariants(xml),
            duration:duration && Number(duration[1] || 0)*86400 + Number(duration[2] || 0)*3600 +
                Number(duration[3] || 0)*60 + Number(duration[4] || 0)};
    }
    // Only metadata from the master playlist is needed to list the encodings.
    function hlsVariants(list,base) {
        const audioTracks = list.audio.filter(t => t.TYPE === 'AUDIO');
        return list.variants.map(v => {
            const [w,h] = (v.RESOLUTION || '').split('x').map(Number);
            const audio = audioTracks.filter(t => t['GROUP-ID'] === v.AUDIO);
            const chosen = hlsAudio(audio,v.AUDIO);
            return {url:v.url,height:Math.min(w,h) || 0,fps:Number(v['FRAME-RATE']) || 0,codec:SnagFormat.codec(v.CODECS,'video'),
                bandwidth:Number(v.BANDWIDTH) || 0,bitrate:Number(v['AVERAGE-BANDWIDTH'] || v.BANDWIDTH) || 0,
                externalAudio:audio.length > 0 && audio.every(t => t.URI),
                audioUrl:chosen && address(chosen.URI,base),
                includesAudio:audio.length > 0 || !!SnagFormat.codec(v.CODECS,'audio')};
        });
    }
    function dashAudioBitrate(audio) {
        // The downloader takes the highest bandwidth in mpd-parser's default audio group.
        // When there is no explicit main group, only use a rate common to every possible choice.
        const groups = new Map();
        for (const rep of audio) {
            const set = rep.parentElement;
            const lang = rep.getAttribute('lang') || set.getAttribute('lang');
            const label = rep.getAttribute('label') || set.querySelector(':scope > Label')?.textContent.trim() || set.getAttribute('label');
            const role = set.querySelector(':scope > Role')?.getAttribute('value');
            const key = label || (lang ? lang + (role ? ' (' + role + ')' : '') : 'main');
            const main = role === 'main', group = groups.get(key) || {main,rate:0};
            if (group.main !== main) return;
            group.rate = Math.max(group.rate,Number(rep.getAttribute('bandwidth') || set.getAttribute('bandwidth')) || 0);
            groups.set(key,group);
        }
        const candidates = [...groups.values()], mains = candidates.filter(g => g.main);
        const rates = new Set((mains.length ? mains : candidates).map(g => g.rate));
        if (rates.size === 1) return rates.values().next().value;
    }
    function dashVariants(xml) {
        const representations = Array.from(xml.getElementsByTagNameNS('*','Representation'));
        const audio = representations.filter(r => {
            const mime = r.getAttribute('mimeType') || r.parentElement?.getAttribute('mimeType');
            return mime === 'audio/mp4' || mime === 'audio/webm' || (r.getAttribute('contentType') || r.parentElement?.getAttribute('contentType')) === 'audio';
        });
        const soundRate = xml.getElementsByTagNameNS('*','Period').length === 1 && dashAudioBitrate(audio);
        return representations.map(rep => {
            const attr = name => rep.getAttribute(name) || rep.parentElement?.getAttribute(name);
            const [rate,divisor = 1] = (attr('frameRate') || '').split('/').map(Number);
            const bitrate = Number(attr('bandwidth')), codecs = attr('codecs');
            const includesAudio = !!SnagFormat.codec(codecs,'audio');
            return {repId:rep.getAttribute('id'),height:Math.min(Number(attr('width')),Number(attr('height'))),fps:rate/divisor || 0,
                codec:SnagFormat.codec(codecs,'video'),bitrate,type:attr('mimeType') || attr('contentType'),includesAudio,
                pictureOnly:audio.length > 0 && !includesAudio,totalBitrate:!includesAudio && bitrate > 0 && soundRate > 0 ? bitrate + soundRate : undefined};
        }).filter(v => !/^audio/i.test(v.type) && (v.height || v.codec || /^video/i.test(v.type)));
    }
    function videoVariants(text,source) {
        const variants = source.playlist === 'hls' ? hlsVariants(hls(text,source.url),source.url) : dashVariants(dashDocument(text));
        return variants.filter(v=>v.height && v.codec);
    }
    async function dashTracks(file,mode,read) {
        const {text,url} = await read(file);
        const xml = dashDocument(text);
        const data = mpdParser.parse(text,{manifestUri:url});
        const best = xs => [...xs].sort((a,b) => (b.attributes?.BANDWIDTH || 0) - (a.attributes?.BANDWIDTH || 0))[0];
        const groups = Object.values(data.mediaGroups?.AUDIO?.audio || {});
        const sound = best((groups.find(g => g.default) || groups[0])?.playlists || []);
        let pictures = data.playlists || [];
        if (file.quality) {
            const representations = Array.from(xml.getElementsByTagNameNS('*','Representation'));
            pictures = pictures.filter(p => {
                const a = p.attributes || {};
                if (file.quality.repId && String(a.NAME) !== file.quality.repId) return false;
                const rep = representations.find(r=>r.getAttribute('id') === String(a.NAME));
                const attr = name => rep?.getAttribute(name) || rep?.parentNode?.getAttribute(name);
                if (!file.quality.repId && file.quality.bitrate && Number(a.BANDWIDTH || attr('bandwidth')) !== file.quality.bitrate) return false;
                return (!file.quality.height || matchesQuality(file.quality,a.RESOLUTION?.width || attr('width'),a.RESOLUTION?.height || attr('height'),
                    attr('frameRate') || a['FRAME-RATE'])) && matchesCodec(file.quality,attr('codecs') || a.CODECS);
            });
            if (!pictures.length) throw new Error('mediaSegmentQuality');
        }
        const picture = best(pictures);
        const tracks = mode === 'audio' ? [sound || picture] : mode === 'full' && picture && sound ? [picture,sound] : [picture || sound];
        const multiplePeriods = xml.getElementsByTagNameNS('*','Period').length !== 1;
        return tracks.map(p => {
            const track = dashTrack({...file,url,kind:p && p === sound ? 'audio' : file.kind,
                clipTimelineUnsafe:multiplePeriods || !!p?.discontinuityStarts?.length},p);
            if (data.duration > 0) track.presentationDuration = data.duration;
            if (!multiplePeriods && p.sidx) {
                // SegmentBase only advertises the byte index. Its clock may not
                // start at zero, and attributes can be inherited from the set or Period.
                const rep = [...xml.getElementsByTagNameNS('*','Representation')].find(r=>r.id === p.attributes?.NAME);
                const attr = name => {
                    for (let node=rep;node;node=node.parentElement) {
                        const base = [...node.children].find(e=>e.localName==='SegmentBase' && e.hasAttribute(name));
                        if (base) return Number(base.getAttribute(name));
                    }
                };
                const scale = attr('timescale') ?? 1, offset = attr('presentationTimeOffset') ?? 0;
                const shift = p.timeline-offset/scale;
                if (rep && Number.isFinite(shift) && scale>0) track.clockShift = shift;
                if (!rep || track.clockShift !== 0) track.clipTimelineUnsafe = true;
            }
            return track;
        });
    }

    // Keep the initialization data and nominal presentation times separate. FFmpeg
    // sees each downloaded input starting at its own first retained media packet.
    function trackTimeline(track,origin) {
        if (track.clipTimelineUnsafe) return;
        const media = [];
        let init, end;
        for (const part of track.parts) {
            if (part.init) {
                if (media.length) return; // changing initialization/configuration
                init = part;
                continue;
            }
            if (!Number.isFinite(part.duration) || part.duration <= 0) return;
            const start = part.presentationTime ?? end ?? origin;
            if (!Number.isFinite(start) || end !== undefined && Math.abs(start-end) > 0.002) return;
            end = start + part.duration;
            media.push({part,start,end});
        }
        if (media.length) return {media,init,end};
    }
    function clipPlan(tracks,clip,forceFull = false,options = {}) {
        const {start,end} = clip;
        if (!Number.isFinite(start) || start < 0 || end != null && (!Number.isFinite(end) || end <= start) ||
            !start && end == null) throw new Error('mediaClipInvalid');
        const whole = {start,end:end ?? null,strategy:'full',offsets:tracks.map(()=>0)};
        const hlsClocks = tracks.every(t=>Number.isFinite(t.programStart) && !t.clipTimelineUnsafe);
        const earliestClock = hlsClocks ? Math.min(...tracks.map(t=>t.programOrigin ?? t.programStart)) : 0;
        const timelines = tracks.map(track=>trackTimeline(track,hlsClocks ? (track.programStart-earliestClock)/1000 : 0));
        if (tracks.every(t=>Number.isFinite(t.clockShift))) whole.clockShifts = tracks.map(t=>t.clockShift);
        const declaredDuration = tracks[0]?.presentationDuration;
        if (declaredDuration > 0) whole.duration = declaredDuration;
        if (timelines.some(t => !t)) return whole;
        if (hlsClocks || tracks.every(t=>t.playlist==='dash' && t.parts.some(p=>Number.isFinite(p.presentationTime)))) {
            whole.fullOffsets = timelines.map(t=>t.media[0].start);
        } else if (tracks.length>1) {
            // No shared presentation-time anchor. Check the retained packet clocks
            // before offsetting either input or promising a sparse result.
            whole.sharedClock = true;
        }
        const duration = Math.min(declaredDuration || Infinity, Math.max(...timelines.map(t=>t.end)));
        if (start >= duration || end != null && end > duration + 0.05 || !start && end >= duration) throw new Error('mediaClipInvalid');
        whole.duration = duration;
        whole.end = Math.min(end ?? duration,duration);
        if (forceFull) return whole;
        const first = timelines.map(({media})=>media.findIndex(segment=>segment.end > start));
        if (first.some(index=>index < 0)) return whole;
        // Decode from the segment before the video cut. Fetch matching audio
        // even when its segments use completely different durations.
        let from = options.clipFromStart ? -Infinity : Math.max(0,start-(options.clipPreroll || 0));
        for (let i=0;i<tracks.length;i++) {
            const preceding = options.clipPreroll ? 2 : 1;
            if (tracks[i].kind !== 'audio') from = Math.min(from,timelines[i].media[Math.max(0,first[i]-preceding)].start);
        }
        const selected = timelines.map(({media}) => media.filter(s=>s.end > from && s.start < whole.end));
        if (selected.some(parts=>!parts.length) || selected.every((parts,i)=>parts.length===timelines[i].media.length)) return whole;
        for (const [i,track] of tracks.entries()) {
            const parts = selected[i].map(s=>s.part);
            track.parts = timelines[i].init ? [timelines[i].init,...parts] : parts;
            track.size = rangeSize(track.parts);
        }
        return {...whole,strategy:options.clipFromStart ? 'prefix' : 'segments',offsets:selected.map(parts=>parts[0].start)};
    }
    function mergeClipRanges(parts) {
        const result = [];
        for (const part of parts) {
            const previous = result.at(-1);
            if (part.range && previous?.range && !part.key && !previous.key && part.url===previous.url &&
                previous.range.offset+previous.range.length===part.range.offset) {
                previous.range.length += part.range.length;
            } else result.push(part.range ? {...part,range:{...part.range}} : part);
        }
        return result;
    }
    // A loader can add a query to a queryless playlist reference. Only use a complete observed URL for
    // the same origin and pathname. Two different requests for that path make the lookup ambiguous.
    function observedRequests(urls) {
        const requests = new Map();
        for (const url of urls) {
            if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
            const path = url.split('?',1)[0];
            requests.set(path,requests.has(path) && requests.get(path) !== url ? null : url);
        }
        return requests;
    }
    async function plan(request,read) {
        let files = request.files;
        const {observedUrls,...first} = files[0];
        const seen = new Set(observedUrls || []);
        const observed = observedRequests(seen);
        const resolve = url => observed.get(url) || url;
        const readList = observed.size ? file => read({...file,url:resolve(file.url)}) : read;
        if (first.playlist === 'hls') files = await hlsTracks(first,request.mode,readList,url => seen.has(resolve(url)),request.clip);
        if (first.playlist === 'dash') files = await dashTracks(first,request.mode,readList);
        const tracks = files.map(f => ({...f,parts:f.parts || (f.local || f.recording ? [] : [{url:address(f.url)}])}));
        for (const track of tracks) if (track.playlist) {
            // The manifest response describes a text document. Only explicit byte ranges give a media byte count.
            track.size = rangeSize(track.parts);
        }
        if (observed.size) for (const track of tracks) {
            for (const part of track.parts) {
                part.url = resolve(part.url);
                if (part.key && /^https?:/i.test(part.key.url)) part.key = {...part.key,url:resolve(part.key.url)};
            }
        }
        // Ordinary complete files retain their original container, tracks and metadata.
        const clip = request.clip && clipPlan(tracks,request.clip,request.forceFullClip,request);
        // A server can ignore Range and return 200. Reading contiguous clear
        // ranges together avoids repeatedly discarding the same large prefix.
        if (clip?.strategy==='full') for (const track of tracks) {
            if (track.playlist && track.parts.length>1) track.parts = mergeClipRanges(track.parts);
        }
        const copy = !clip && request.mode === 'full' && tracks.length === 1 && !tracks[0].remux;
        return {tracks,copy,...(clip && {clip})};
    }
    return {address,plan,clipPlan,videoVariants,playlistReferences,observedRequests,revisionKey,contentPath,inlineKey,originReferrer};
})();
