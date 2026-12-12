'use strict';

// Only the offscreen document sees the signed CDN URLs. The sidebar selects
// tracks by ID, including when several tracks have the same language.
globalThis.BiliSubtitles = (() => {
    const origin = 'https://www.bilibili.com';
    const maxTracks = 32, maxFile = 4*1024*1024, maxTotal = 16*1024*1024;
    const languages = {
        zh:'chi',yue:'chi',en:'eng',ja:'jpn',ko:'kor',fr:'fre',de:'ger',es:'spa',it:'ita',pt:'por',
        ru:'rus',ar:'ara',id:'ind',th:'tha',vi:'vie',hi:'hin',ms:'may',tr:'tur',nl:'dut',pl:'pol',
        uk:'ukr',fa:'per',he:'heb',sv:'swe',fi:'fin',no:'nor',da:'dan',cs:'cze',hu:'hun',el:'gre'
    };
    const unavailable = () => new Error('mediaSubtitleUnavailable');
    const failed = () => new Error('mediaSubtitleFailed');
    function normalize(error,signal) {
        signal?.throwIfAborted();
        if (error instanceof Error && /^mediaSubtitle(Login|Unavailable|Failed|Limited)$/.test(error.message)) return error;
        const code = Number(error?.sourceFailure?.status ?? error?.code);
        if (error?.kind === 'limited' || [412,429,-352,-412,-429,-509,-799].includes(code))
            return Object.assign(new Error('mediaSubtitleLimited'),{kind:'limited',code:code || 429});
        if ([401,-101].includes(code)) return new Error('mediaSubtitleLogin');
        if (error?.kind === 'skipped' || [400,403,404,410,451,-400,-403,-404].includes(code)) return unavailable();
        return failed();
    }
    function number(value) {
        return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,18}$/.test(value);
    }
    function identity(input) {
        const {cid,aid,bvid,epId} = input || {};
        const present = value => value != null && value !== '';
        // For a season page the player API can resolve its owner from the
        // selected episode, provided the season also confirms this CID.
        if (!number(cid) || !present(aid) && !present(bvid) && !present(epId) || present(aid) && !number(aid) ||
            present(bvid) && (typeof bvid !== 'string' || !/^BV[a-zA-Z0-9]{1,30}$/.test(bvid)) ||
            present(epId) && !number(epId)) throw unavailable();
        return {cid:String(cid),...aid && {aid:String(aid)},...bvid && {bvid},...epId && {ep_id:String(epId)}};
    }
    function address(raw) {
        if (typeof raw !== 'string' || raw.length > 4096 || !/^(?:https?:)?\/\//i.test(raw) || /[\s\\#\x00-\x1f]/.test(raw)) return;
        let url;
        try { url = new URL(raw,origin); } catch { return; }
        if (url.username || url.password || url.port ||
            !/^(?:(?:i\d+|aisubtitle|subtitle)\.hdslb\.com|subtitle\.bilibili\.com)$/.test(url.hostname) ||
            !/^\/bfs\/(?:ai_)?subtitle\/(?:[\w-]+\/)*[\w-]+(?:\.json)?$/.test(url.pathname)) return;
        url.protocol = 'https:';
        return url.href;
    }
    function descriptor(item) {
        const id = item?.id_str || item?.id, lang = item?.lan;
        if (!number(id) || typeof lang !== 'string' || !/^[a-z]{2,3}(?:-[a-z0-9]{1,8}){0,3}$/i.test(lang)) return;
        const url = address(item.subtitle_url);
        if (!url) return;
        let title = typeof item.lan_doc === 'string' && item.lan_doc.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]+/g,' ').trim().slice(0,80) || lang;
        if ((/^ai-/i.test(lang) || Number(item.type) === 1) && !/自动生成|自动翻译|机器翻译|\bAI\b|auto-generated/i.test(title))
            title += ' ('+(globalThis.chrome?.i18n?.getMessage?.('mediaSubtitleAI') || 'AI')+')';
        return {id:String(id),lang,title,url};
    }
    async function tracks(source,signal) {
        const params = {...source};
        if (params.aid) delete params.bvid;
        const data = await BiliAPI.player(params,signal);
        signal?.throwIfAborted();
        if (data?.need_login_subtitle) throw new Error('mediaSubtitleLogin');
        if (!number(data?.cid) || String(data.cid) !== source.cid ||
            source.aid && data.aid != null && String(data.aid) !== source.aid ||
            source.bvid && data.bvid != null && data.bvid !== source.bvid ||
            source.ep_id && data.ep_id != null && String(data.ep_id) !== source.ep_id ||
            data.is_ugc_pay_preview || data.is_preview || data.is_drm) throw unavailable();
        const entries = data.subtitle?.subtitles ?? [];
        if (!Array.isArray(entries) || entries.length > 256) throw failed();
        const result = new Map();
        for (const item of entries) {
            const track = descriptor(item);
            if (track && !result.has(track.id)) result.set(track.id,track);
            if (result.size >= maxTracks) break;
        }
        if (entries.length && !result.size) throw unavailable();
        return result;
    }

    function timestamp(ms) {
        const pad = n => String(n).padStart(2,'0');
        return pad(Math.floor(ms/3600000))+':'+pad(Math.floor(ms/60000)%60)+':'+pad(Math.floor(ms/1000)%60)+','+
            String(ms%1000).padStart(3,'0');
    }
    function parseCues(data) {
        if (Number(data?.code)) throw normalize(data);
        if (!Array.isArray(data?.body) || data.body.length > 100000) throw failed();
        const cues = [];
        for (const cue of data.body) {
            if (typeof cue?.content !== 'string' || cue.content.length > 16384 || !Number.isFinite(cue.from) ||
                !Number.isFinite(cue.to) || cue.from < 0 || cue.to < cue.from || cue.to >= 360000) throw failed();
            const start = Math.round(cue.from*1000), end = Math.round(cue.to*1000);
            // Keep bilingual line breaks, but no blank separators or extra timing lines.
            const text = cue.content.replace(/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f\ufeff]/g,' ')
                .split(/[\r\n\u2028\u2029]+/).map(line=>line.trim()).filter(Boolean).join('\r\n')
                .replace(/(\d{1,3}:\d{1,2}:\d{1,2}[,.]\d{1,6} *)-->(?= *\d{1,3}:)/g,'$1→');
            if (text && start < end) cues.push({start,end,text});
        }
        if (!cues.length) throw unavailable();
        return cues.sort((a,b)=>a.start-b.start);
    }
    // Only the mux worker knows the downloaded video's duration. Keep the
    // original millisecond timestamps until a track is actually serialized.
    function render(cues,duration = Infinity,begin) {
        if (!(duration > 0)) throw failed();
        const origin = Math.round((begin ?? 0)*1000);
        const limit = Math.floor(duration*1000+1e-7), blocks = [];
        for (const {start,end,text} of cues) {
            if (start >= origin+limit) break;
            const from = Math.max(start-origin,0), to = Math.min(end-origin,limit);
            if (from >= to) continue;
            blocks.push((blocks.length+1)+'\r\n'+timestamp(from)+' --> '+timestamp(to)+
                '\r\n'+text+'\r\n\r\n');
        }
        if (!blocks.length && begin != null) throw new Error('mediaClipNoSubtitles');
        if (!blocks.length) throw unavailable();
        return '\uFEFF'+blocks.join('');
    }
    async function download(url,signal,remaining) {
        const timeout = AbortSignal.timeout(20000);
        const active = signal ? AbortSignal.any([signal,timeout]) : timeout;
        const headers = {referer:origin+'/',origin};
        const response = await fetchPart({url,headers,subtitle:true},{url},active);
        const limit = Math.min(maxFile,remaining);
        const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        const reader = response.body?.getReader();
        let bytes = 0, raw = '';
        const decoder = new TextDecoder('utf-8',{fatal:true});
        try {
            if (response.status !== 200) throw normalize({code:response.status});
            if (response.redirected || !reader || type && !['application/json','text/json','text/plain','application/octet-stream'].includes(type) ||
                Number(response.headers.get('content-length')) > limit) throw failed();
            for (;;) {
                active.throwIfAborted();
                const {value,done} = await reader.read();
                if (done) break;
                bytes += value.length;
                if (bytes > limit) throw failed();
                raw += decoder.decode(value,{stream:true});
            }
            raw += decoder.decode();
        } finally { await reader?.cancel().catch(()=>{}); }
        return {bytes,cues:parseCues(JSON.parse(raw))};
    }

    // A single short-lived selection avoids a second player request on submit.
    // A new list always checks the current account and replaces the old URLs.
    let selection, revision = 0;
    async function list(input,signal) {
        signal?.throwIfAborted();
        const current = ++revision;
        selection = undefined;
        try {
            const source = identity(input), result = await tracks(source,signal);
            if (result.size && current === revision) {
                selection = {key:JSON.stringify(source),result,expires:Date.now()+30000};
                setTimeout(()=>{ if (current === revision) selection = undefined; },30000).unref?.();
            }
            return [...result.values()].map(({id,lang,title})=>({id,lang,title}));
        } catch (error) { throw normalize(error,signal); }
    }
    async function read(input,signal,forMux = false) {
        signal?.throwIfAborted();
        try {
            const source = identity(input), {ids} = input;
            if (!Array.isArray(ids) || !ids.length || ids.length > maxTracks || ids.some(id=>typeof id !== 'string' || !number(id)) ||
                new Set(ids).size !== ids.length) throw unavailable();
            const cached = selection?.key === JSON.stringify(source) && selection.expires > Date.now();
            const available = cached ? selection.result : await tracks(source,signal);
            if (cached) selection = undefined;
            if (ids.some(id=>!available.has(id))) throw unavailable();
            const result = [];
            let remaining = maxTotal;
            for (const id of ids) {
                signal?.throwIfAborted();
                if (!remaining) throw failed();
                const {lang,title,url} = available.get(id);
                const {bytes,cues} = await download(url,signal,remaining);
                remaining -= bytes;
                const code = lang.toLowerCase().replace(/^ai-/,'').split('-')[0];
                const language = languages[code] || (/^[a-z]{3}$/.test(code) ? code : 'und');
                result.push({id,lang,title,language,...(forMux ? {cues} : {text:render(cues)})});
            }
            signal?.throwIfAborted();
            return result;
        } catch (error) { throw normalize(error,signal); }
    }
    return {list,read,render};
})();
