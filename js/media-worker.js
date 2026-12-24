'use strict';

// Each conversion has a fresh worker and a private filesystem. FFmpeg sees seekable
// files, but only the requested packets cross its 32-bit linear memory.
importScripts('../lib/ffmpeg/ffmpeg-core.js');
importScripts('media-formats.js');

function mountDiskFile(fs, path, handle, writable) {
    fs.writeFile(path, new Uint8Array());
    const node = fs.lookupPath(path).node;
    const original = node.node_ops;
    node.node_ops = {
        ...original,
        getattr(n) {
            const stat = original.getattr(n);
            stat.size = handle.getSize();
            stat.blocks = Math.ceil(stat.size / 4096);
            return stat;
        },
        setattr(n, attrs) {
            const {size, ...rest} = attrs;
            if (size !== undefined) {
                if (!writable) throw new fs.ErrnoError(2);
                handle.truncate(size);
            }
            original.setattr(n,rest);
        }
    };
    node.stream_ops = {
        read(stream, buffer, offset, length, position) {
            return handle.read(buffer.subarray(offset, offset + length), {at:position});
        },
        write(stream, buffer, offset, length, position) {
            if (!writable) throw new fs.ErrnoError(2);
            return handle.write(buffer.subarray(offset, offset + length), {at:position});
        },
        llseek(stream, offset, whence) {
            const pos = offset + (whence === 2 ? handle.getSize() : whence === 1 ? stream.position : 0);
            if (!Number.isSafeInteger(pos) || pos < 0) throw new fs.ErrnoError(28);
            return pos;
        }
    };
}

function inspect(core,path) {
    let frameWidth, frameHeight, subtitleCount = 0;
    let height = 0, fps = 0, duration = 0, start = 0, audio = false, video = false, videoCodec = '', audioCodec = '', videoIndex;
    core.setLogger(({message}) => {
        if (/Stream #.*Subtitle:\s*(?:ass|subrip)\b/i.test(message)) subtitleCount++;
        const time = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(message);
        if (time) duration = Number(time[1])*3600 + Number(time[2])*60 + Number(time[3]);
        const offset = /,\s*start:\s*(-?[\d.]+)/.exec(message);
        if (offset) start = Number(offset[1]);
        if (!audio && /Stream #.*Audio:/.test(message)) {
            audio = true;
            audioCodec = SnagFormat.codec(/Audio:\s*([\w-]+)/.exec(message)?.[1],'audio');
        }
        if (video || !/Stream #.*Video:/.test(message) || message.includes('attached pic')) return;
        video = true;
        videoIndex = Number(/Stream #0:(\d+)/.exec(message)?.[1]);
        videoCodec = SnagFormat.codec(/Video:\s*([\w-]+)/.exec(message)?.[1],'video');
        const size = /[, ](\d{2,5})x(\d{2,5})(?:[ ,\[]|$)/.exec(message);
        if (size) {
            frameWidth = Number(size[1]); frameHeight = Number(size[2]);
            height = Math.min(frameWidth,frameHeight);
        }
        fps = Number(/([\d.]+) fps\b/.exec(message)?.[1]);
    });
    core.reset();
    core.exec('-hide_banner','-protocol_whitelist','file','-i',path);
    return {height,fps,duration,start,audio,video,videoCodec,audioCodec,videoIndex,frameWidth,frameHeight,subtitleCount};
}
function inspectOutput(core,expected,mode,tracks) {
    const {height,fps,duration,audio,video,videoCodec,audioCodec,subtitleCount}=inspect(core,'/output');
    if (mode === 'mkv' && (!video || !tracks || subtitleCount !== tracks)) throw new Error('mediaDanmakuMux');
    const codec = video ? videoCodec : audioCodec;
    if (!expected) return codec;
    if (mode !== 'video' && expected.audio !== false && !audio) throw new Error('mediaNoAudio');
    if (mode !== 'audio' && !video) throw new Error('mediaNoVideo');
    if (mode !== 'audio' && (expected.height && height !== expected.height || expected.fps && !(Math.abs(fps-expected.fps) <= 0.6))) throw new Error('mediaSegmentQuality');
    if (mode !== 'audio' && expected.codec && videoCodec !== expected.codec) throw new Error('mediaCodecUnavailable');
    if (mode !== 'video' && expected.audioCodec && audioCodec !== expected.audioCodec) throw new Error('mediaCodecUnavailable');
    if (!duration || expected.duration && Math.abs(duration-expected.duration) > Math.max(0.25,Math.min(1,expected.duration*0.003),expected.tolerance || 0)) throw new Error('mediaSegmentIncomplete');
    return codec;
}

// Read packet timestamps with the same demuxer that will do the stream copy.
// Seeking a TS may land after a keyframe. Back up farther if the first window has none.
function precedingKey(core,index,stream,offset,target) {
    let span = 4;
    for (;;) {
        const seek = Math.max(0,target-offset-span);
        let video = false, key = false, found;
        core.setLogger(({message}) => {
            const packet = /stream #(\d+):/i.exec(message);
            if (packet) { video = Number(packet[1]) === stream.videoIndex; key = false; }
            if (!video) return;
            if (/keyframe=1/.test(message)) key = true;
            const times = key && /dts=([-\d.]+|N\/A)\s+pts=([-\d.]+)/i.exec(message);
            if (!times) return;
            const pts = Number(times[2])-stream.start+offset;
            const dts = Number(times[1])-stream.start+offset;
            if (pts <= target+0.001 && (!found || pts>found.pts)) found={pts,dts:Number.isFinite(dts) ? dts : pts};
        });
        core.reset();
        core.exec('-hide_banner','-nostats','-dump','-protocol_whitelist','file',
            ...(seek ? ['-ss',seek.toFixed(6)] : []),'-i','/input'+index,'-t',Math.max(0.25,target-offset-seek+0.25).toFixed(6),
            '-map','0:V:0','-c','copy','-f','null','-');
        if (found || !seek) return found;
        span *= 4;
    }
}
function clipWindow(core,inputs,clip,mode,quality,audioOnly) {
    const streams=inputs.map((_,i)=>inspect(core,'/input'+i));
    const index=streams.findIndex(s=>s.video);
    if (index<0 && mode!=='audio' && !audioOnly) throw new Error('mediaNoVideo');
    const duration=clip.duration || (clip.strategy==='full' && Math.max(...streams.map(s=>s.duration))) || null;
    const end=clip.end ?? duration;
    if (end != null && (clip.start >= end || duration && end > duration+0.05 || !clip.start && duration && Math.abs(end-duration)<0.0001))
        throw new Error('mediaClipInvalid');
    // Complete tracks share their source clock. Subtract the same origin so a
    // delayed audio track keeps its delay. Partial tracks have separate manifest offsets.
    let offsets;
    if (clip.strategy==='full') {
        const origin=Math.min(...streams.map(s=>s.start));
        offsets=clip.fullOffsets || streams.map((s,i)=>s.start+(clip.clockShifts?.[i] ?? (clip.playerClock ? 0 : -origin)));
    } else if (clip.sharedClock && index>=0) {
        const origin=streams[index].start-clip.offsets[index];
        offsets=streams.map(s=>s.start-origin);
        if (offsets.some((value,i)=>Math.abs(value-clip.offsets[i])>0.2))
            throw new Error('mediaClipRangeUnavailable');
    } else offsets=clip.offsets;
    let begin=clip.start;
    if (mode!=='audio' && index>=0 && begin>0) {
        const key=precedingKey(core,index,streams[index],offsets[index],begin);
        if (key) begin=Math.max(0,Math.min(key.pts,key.dts)-0.001);
        else if (clip.strategy==='segments') throw new Error('mediaClipKeyUnavailable');
        else if (begin > 1/Math.max(1,streams[index].fps || 24)) throw new Error('mediaSegmentIncomplete');
        else begin=0;
    }
    const args=['-copyts'];
    for (const [i,stream] of streams.entries()) {
        const seek=Math.max(0,begin-offsets[i]-4);
        // FFmpeg accepts decimal timestamps but rejects exponential notation
        // (a sub-microsecond difference can result from playlist time arithmetic).
        args.push('-protocol_whitelist','file','-itsoffset',(offsets[i]-stream.start).toFixed(6),
            ...(seek ? ['-ss',seek.toFixed(6)] : []),'-i','/input'+i);
    }
    const output=[...(begin ? ['-ss',begin.toFixed(6)] : []),...(end!=null ? ['-t',(end-begin).toFixed(6)] : [])];
    const picture=streams[index];
    return {args,output,begin,end,mode:mode==='full' && audioOnly ? 'audio' : mode,
        expected:{height:quality?.height || picture?.height,codec:quality?.codec || picture?.videoCodec,
            fps:quality?.fps,audio:!!quality?.videoId || streams.some(s=>s.audio),audioCodec:streams.find(s=>s.audio)?.audioCodec,
            duration:end!=null ? end-begin : 0,tolerance:Math.max(0.35,picture?.fps ? 3/picture.fps : 0)}};
}

function encodeGif(core,output) {
    const input = inspect(core,'/input0');
    if (!input.video) throw new Error('mediaGifFailed');
    // Read the seekable MP4 twice. A split feeding palettegen and paletteuse
    // in a single pass can queue every decoded frame in the Wasm heap.
    const run = (...args) => {
        core.reset();
        if (core.exec('-hide_banner','-nostats','-xerror','-protocol_whitelist','file','-i','/input0',...args) !== 0)
            throw new Error('mediaGifFailed');
    };
    // Keep the original dimensions and timestamps. Browsers can stretch GIF
    // delays below two centiseconds, so reduce very high frame rates.
    const rate = input.fps > 50 ? 'fps=30,' : '';
    run('-map','0:V:0','-vf',rate+'palettegen','-frames:v','1','-update','1','/palette.png');
    run('-protocol_whitelist','file','-i','/palette.png','-filter_complex',
        '[0:V:0]'+rate+'format=bgra[frames];[frames][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle[out]',
        '-map','[out]','-an','-fps_mode','vfr','-enc_time_base','1:100','-loop','0','-f','gif','/output');
    output.flush();
    const header = new Uint8Array(6);
    output.read(header,{at:0});
    if (SnagFormat.imageMime(header) !== 'image/gif') throw new Error('mediaGifFailed');
    return {ext:'gif'};
}

async function convert({inputs, output, mode, paired, expected, clip, audioOnly, comments, danmaku, subtitles = []}) {
    const handles = [];
    try {
        const wasm = new URL('../lib/ffmpeg/ffmpeg-core.wasm', location.href).href;
        const core = await createFFmpegCore({mainScriptUrlOrBlob:'#' + btoa(JSON.stringify({wasmURL:wasm}))});
        for (const [i,file] of [...inputs,output].entries()) {
            let handle;
            if (file instanceof Blob) {
                const reader = new FileReaderSync();
                handle = {getSize:() => file.size,close:() => {},
                    read(target,{at}) {
                        const chunk = new Uint8Array(reader.readAsArrayBuffer(file.slice(at,at + target.length)));
                        target.set(chunk);
                        return chunk.length;
                    }};
            } else handle = await file.createSyncAccessHandle();
            handles.push(handle);
            mountDiskFile(core.FS,i < inputs.length ? '/input' + i : '/output',handle,i === inputs.length);
        }
        if (mode === 'gif') return encodeGif(core,handles.at(-1));
        const flags = ['-hide_banner','-nostats'];
        const window = clip && clipWindow(core,inputs,clip,mode,expected,audioOnly);
        const args = window ? window.args : inputs.flatMap((_,i)=>['-protocol_whitelist','file','-i','/input'+i]);
        if (window) { mode=window.mode; expected=window.expected; core.reset(); }
        let codec = '', missing = false, hasVideo = false;
        core.setLogger(({message}) => {
            if (!codec) codec = /\bAudio:\s*([\w]+)/.exec(message)?.[1] || '';
            if (/\bVideo:/.test(message) && !message.includes('attached pic')) hasVideo = true;
            if (/matches no streams|does not contain any stream/i.test(message)) missing = true;
        });
        let ext = 'mp4', format = 'mp4';
        let audioFirst = false, picture;
        if (mode === 'mkv') {
            picture = inspect(core,'/input0');
            audioFirst = paired && !picture.video;
            if (audioFirst) picture = inspect(core,'/input1');
            if (!picture.video) throw new Error('mediaNoVideo');
            core.reset();
        } else if (paired) {
            core.exec(...flags,'-protocol_whitelist','file','-i','/input0');
            audioFirst = !hasVideo;
            core.reset();
        }
        if (mode === 'audio') {
            core.exec(...flags, ...args);
            core.reset();
            const audioTypes = {aac:['m4a','ipod'],alac:['m4a','ipod'],mp3:['mp3','mp3'],flac:['flac','flac'],opus:['opus','opus'],vorbis:['ogg','ogg']};
            [ext,format] = audioTypes[codec] || ['mka','matroska'];
            // Raw FLAC encodes absolute sample numbers inside its frames. A
            // Matroska timeline can offset them losslessly for a proper clip.
            if (window && codec==='flac') [ext,format]=['mka','matroska'];
            if (window && /^pcm_(?:[suf](?:8|16le|24le|32le|64le)|alaw|mulaw)$/.test(codec)) [ext,format]=['wav','wav'];
        }
        const map = mode === 'audio' ? ['-map','0:a:0'] : mode === 'video' ? ['-map','0:V:0'] :
            paired ? ['-map', (audioFirst ? '1' : '0') + ':V:0','-map',(audioFirst ? '0' : '1') + ':a:0'] :
            ['-map','0:V:0?','-map','0:a?'];
        const subtitleFlags = [];
        if (mode === 'mkv') {
            // Stream copy drops packets before output -ss. Use the first
            // representable ASS/SRT tick at or after that cut, both for
            // clipping the cues and for -itsoffset. Never shift the A/V.
            if (window && !(window.end > window.begin)) throw new Error('mediaClipInvalid');
            const cutUs = Math.round((window?.begin ?? 0)*1e6);
            const assBegin = Math.ceil(cutUs/10000)/100;
            const srtBegin = Math.ceil(cutUs/1000)/1000;
            const end = window ? window.end : picture.duration || danmaku?.duration || 0;
            if (subtitles.length) importScripts('bili-subtitles.js');
            if (comments) {
                importScripts('danmaku-ass.js');
                if (window && assBegin >= end) throw new Error('mediaClipNoDanmaku');
                const subtitle = DanmakuASS.render(comments,{duration:end-assBegin,begin:assBegin,
                    width:picture.frameWidth || danmaku.width,height:picture.frameHeight || danmaku.height});
                if (!subtitle.count) throw new Error(window ? 'mediaClipNoDanmaku' : 'mediaDanmakuEmpty');
                subtitles.unshift({text:subtitle.text,title:danmaku.title,language:'chi',ass:true});
            }
            for (const [i,track] of subtitles.entries()) {
                const type = track.ass ? 'ass' : 'srt', path = '/sub'+i+'.'+type;
                const begin = track.ass ? assBegin : srtBegin;
                if (window && begin >= end) throw new Error('mediaClipNoSubtitles');
                const text = track.ass ? track.text : BiliSubtitles.render(track.cues,end-begin,window ? begin : undefined);
                core.FS.writeFile(path,new TextEncoder().encode(text));
                if (begin) args.push('-itsoffset',begin.toFixed(6));
                args.push('-protocol_whitelist','file','-f',type,'-i',path);
                map.push('-map',(inputs.length+i)+':s:0');
                subtitleFlags.push('-metadata:s:s:'+i,'title='+track.title,'-metadata:s:s:'+i,'language='+track.language,
                    '-disposition:s:'+i,i === 0 ? 'default' : '0');
            }
            ext = 'mkv'; format = 'matroska';
        }
        const exec = type => core.exec(...flags, ...args, ...map, ...(window?.output || []), '-c','copy','-map_metadata','-1',
            ...subtitleFlags,...(type === 'mp4' ? ['-movflags','+faststart'] : []),'-f',type,'/output');
        missing = false;
        if (exec(format) !== 0) {
            if (mode === 'mkv') throw new Error('mediaDanmakuMux');
            if (missing) throw new Error(mode === 'video' ? 'mediaNoVideo' : 'mediaNoAudio');
            core.reset();
            ext = mode === 'audio' ? 'mka' : 'mkv';
            if (exec('matroska') !== 0) throw new Error('mediaBadFile');
        }
        const last = handles[handles.length-1];
        last.flush();
        if (!last.getSize()) throw new Error('mediaBadFile');
        return {ext,codec:inspectOutput(core,expected,mode,subtitles.length)};
    } finally {
        for (const handle of handles) handle.close();
    }
}
self.onmessage = async event => {
    try { self.postMessage(await convert(event.data)); }
    catch (error) { self.postMessage({error:error.name === 'QuotaExceededError' ? 'mediaSpace' : error.message}); }
};
