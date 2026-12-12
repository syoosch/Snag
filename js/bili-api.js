'use strict';

// Runs in the offscreen document. All API and file requests share its scoped header rules.
globalThis.BiliAPI = (() => {
    const api = 'https://api.bilibili.com';
    const player = 'https://www.bilibili.com', space = 'https://space.bilibili.com';
    const catalogPaths = new Set(['/x/web-interface/view','/pgc/view/web/season','/x/v2/history/toview',
        '/x/v3/fav/folder/created/list-all','/x/v3/fav/resource/list','/x/polymer/web-space/seasons_archives_list',
        '/x/series/archives','/x/series/series']);
    const rotate = [[7,12,17,22],[5,9,14,20],[4,11,16,23],[6,10,15,21]];
    const constants = Array.from({length:64},(_,i) => Math.floor(Math.abs(Math.sin(i+1))*2**32));
    function md5(text) {
        const bytes = new TextEncoder().encode(text);
        const padded = new Uint8Array(Math.ceil((bytes.length+9)/64)*64);
        padded.set(bytes); padded[bytes.length] = 128;
        const view = new DataView(padded.buffer);
        view.setBigUint64(padded.length-8,BigInt(bytes.length)*8n,true);
        const state = new Int32Array([0x67452301,0xefcdab89,0x98badcfe,0x10325476]);
        for (let block = 0; block < padded.length; block += 64) {
            let [a,b,c,d] = state;
            for (let i = 0; i < 64; i++) {
                const round = i >> 4;
                let mix, index;
                switch (round) {
                    case 0: mix = (b & c) | (~b & d); index = i; break;
                    case 1: mix = (d & b) | (~d & c); index = 5*i+1; break;
                    case 2: mix = b ^ c ^ d; index = 3*i+5; break;
                    default: mix = c ^ (b | ~d); index = 7*i;
                }
                const word = a + mix + constants[i] + view.getUint32(block+4*(index%16),true);
                const shift = rotate[round][i%4];
                [a,b,c,d] = [d,(b + ((word << shift) | (word >>> (32-shift)))) | 0,b,c];
            }
            [a,b,c,d].forEach((word,i) => { state[i] += word; });
        }
        return Array.from(state,word => [0,8,16,24].map(s => ((word >>> s) & 255).toString(16).padStart(2,'0')).join('')).join('');
    }
    const keyOrder = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13];
    let key, expires = 0;
    function failure(code,kind = 'failed') {
        if ([412,429,-412,-352,-799].includes(code)) kind = 'limited';
        else if ([401,403,404,410,-101,-102,-104,-403,-404,-400,-10403,6002003,6002004,10015002].includes(code)) kind = 'skipped';
        return Object.assign(new Error(kind === 'limited' ? 'batchRateLimit' : kind === 'skipped' ? 'batchUnavailable' : 'batchApiFailed'),{kind,code});
    }
    async function request(path,params,signal,origin = player) {
        signal = signal ? AbortSignal.any([signal,AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000);
        const query = typeof params === 'string' ? params : new URLSearchParams(params).toString();
        const url = api + path + (query ? '?' + query : '');
        const headers = {referer:origin+'/',origin};
        let response;
        try { response = await fetchPart({url,headers},{url},signal); }
        catch (error) {
            if (error.sourceFailure?.status) throw failure(error.sourceFailure.status);
            throw error;
        }
        const body = await response.json();
        if (Number(body.code) && !(path === '/x/web-interface/nav' && Number(body.code) === -101 && body.data?.wbi_img)) {
            const denied = /无权|权限不足|未登录|仅限.*会员|地区限制|版权限制|已失效|不存在|已删除|未购买|not (?:permitted|available in)|access denied/i.test(body.message || '');
            throw failure(Number(body.code),denied ? 'skipped' : 'failed');
        }
        if (path.endsWith('/playurl')) guarded(body);
        return body.result ?? body.data;
    }
    async function catalog({path,params,spacePage}) {
        if (!catalogPaths.has(path)) throw new Error('mediaBadFile');
        return request(path,params,null,spacePage ? space : player);
    }
    async function signingKey(signal) {
        if (!key || Date.now() >= expires) {
            const data = await request('/x/web-interface/nav',{},signal);
            const names = [data?.wbi_img?.img_url,data?.wbi_img?.sub_url].map(url => {
                try { return /\/([^/]+)\.[^./]+$/.exec(new URL(url,api).pathname)?.[1]; }
                catch { return null; }
            });
            const joined = names.join('');
            if (!names.every(Boolean) || joined.length <= Math.max(...keyOrder)) throw failure();
            key = keyOrder.map(i => joined[i]).join('');
            expires = Date.now() + 3600000;
        }
        return key;
    }
    async function signed(params,signal) {
        const mixin = await signingKey(signal);
        const values = {...params,wts:Math.floor(Date.now()/1000)};
        const query = Object.keys(values).sort().map(k => encodeURIComponent(k)+'='+encodeURIComponent(String(values[k]).replace(/[!'()*]/g,''))).join('&');
        return query+'&w_rid='+md5(query+mixin);
    }
    function guarded(data) {
        const info = data?.video_info || data;
        const flagged = value => value === true || value === 'true' || Number(value) > 0;
        const layers = [data,info,data?.play_view_business_info];
        const drm = layers.some(v=>flagged(v?.is_drm));
        if (drm || layers.some(v=>flagged(v?.is_preview))) {
            throw Object.assign(new Error(drm ? 'batchDrm' : 'batchPreview'),{kind:'skipped'});
        }
        return info;
    }
    function urls(track) {
        const addresses = [track?.baseUrl || track?.base_url || track?.url,...(track?.backupUrl || track?.backup_url || [])];
        return [...new Set(addresses.filter(v => typeof v === 'string').map(v => v.startsWith('//') ? 'https:'+v : v)
            .filter(v => /^https?:\/\//i.test(v)))];
    }
    function select(info,policy) {
        const dash = info?.dash || {};
        const cap = Number(policy.quality) || 127;
        const videos = (dash.video || []).filter(v => v?.id > 0 && Number.isFinite(Number(v.id)) && urls(v).length);
        const qualities = videos.map(v => Number(v.id));
        const withinCap = qualities.filter(q => q <= cap);
        const quality = withinCap.length ? Math.max(...withinCap) : Math.min(...qualities);
        const tier = videos.filter(v => Number(v.id) === quality);
        const tier4k = tier.some(v => Number(v.height) >= 2160) || [120,127].includes(quality);
        const order = tier4k ? ['H.265','AV1','H.264'] : ['H.264','H.265','AV1'];
        if (policy.codec && policy.codec !== 'auto') order.unshift(policy.codec);
        const videoCodec = v => SnagFormat.codec(v?.codecs,'video') || ({7:'H.264',12:'H.265',13:'AV1'})[v?.codecid] || '';
        const rank = v => order.includes(videoCodec(v)) ? order.indexOf(videoCodec(v)) : order.length;
        const video = tier.sort((a,b) => rank(a)-rank(b) || (b.bandwidth || 0)-(a.bandwidth || 0))[0];
        const audioCodec = a => SnagFormat.codec(a?.codecs,'audio') || (a?.id === 30251 ? 'FLAC' : a?.id === 30250 ? 'E-AC-3' : 'AAC');
        const audioTracks = [...(dash.audio || []),dash.flac?.audio,...(dash.dolby?.audio || [])].filter(v => v && urls(v).length);
        const soundRank = a => {
            const codec = audioCodec(a);
            if (policy.audio === 'best') return codec === 'FLAC' ? 0 : /AC-3/.test(codec) ? 1 : 2;
            return /AAC/.test(codec) ? 0 : 1;
        };
        const audio = audioTracks.sort((a,b) => soundRank(a)-soundRank(b) || (b.bandwidth || 0)-(a.bandwidth || 0))[0];
        const headers = {referer:player+'/',origin:player};
        function file(track,kind) {
            const [url,...backups] = urls(track);
            return {url,backups,kind,headers,size:track.size,ext:'m4s'};
        }
        const {mode} = policy;
        if ((mode === 'audio' || video) && (mode === 'video' || audio)) {
            const files = [];
            if (mode !== 'audio') files.push(file(video,'video'));
            if (mode !== 'video') files.push(file(audio,'audio'));
            return {files,quality:mode !== 'audio' ? quality : null,codec:mode !== 'audio' ? videoCodec(video) : audioCodec(audio),
                audioCodec:mode !== 'video' ? audioCodec(audio) : ''};
        }
        const direct = info?.durl?.length === 1 && info.durl[0];
        const complete = !direct?.length || !info?.timelength || Number(direct.length)+2000 >= Number(info.timelength);
        if (direct && complete && urls(direct).length && (mode === 'audio' || Number(info.quality || 0) <= cap)) {
            const item = file(direct,'video');
            item.ext = /\.(flv|webm)(?:[?#]|$)/i.exec(item.url)?.[1] || 'mp4';
            item.remux = item.ext === 'flv';
            return {files:[item],quality:mode !== 'audio' ? info.quality : null,codec:''};
        }
    }
    async function episode(epId,signal,cid) {
        const season = await request('/pgc/view/web/season',{ep_id:epId},signal);
        const ep = [...(season?.episodes || []),...(season?.section || []).flatMap(s=>s.episodes || [])]
            .find(e=>String(e.id || e.ep_id) === String(epId) && (!cid || String(e.cid) === String(cid)));
        if (!ep?.cid) throw failure(-404);
        guarded(season);
        guarded(ep);
        return ep;
    }
    // Looking up languages may need the selected part's CID, never its media URLs.
    async function partInfo(row,signal) {
        signal?.throwIfAborted();
        let {cid,aid,bvid,epId,duration,dimension} = row;
        if (row.invalid || !epId && !aid && !bvid) throw failure(-404);
        if (!cid && epId) {
            const ep = await episode(epId,signal);
            cid = ep.cid; aid ||= ep.aid; bvid ||= ep.bvid;
            duration ||= Number(ep.duration)/1000;
            dimension ||= ep.dimension;
        } else if (!cid) {
            const view = await request('/x/web-interface/view',bvid ? {bvid} : {aid},signal);
            const part = Number(row.part || 1);
            const page = view?.pages?.find(p => Number(p.page) === part);
            cid = page?.cid || (part === 1 && !view?.pages?.length && view?.cid);
            if (!cid) throw failure(-404);
            guarded(view);
            aid ||= view.aid; bvid ||= view.bvid;
            duration = page?.duration || duration || view.duration;
            dimension = page?.dimension || dimension || view.dimension;
        }
        return {cid:String(cid),aid,bvid,epId,duration,dimension};
    }
    async function subtitleSource(row,signal) {
        const {cid,aid,bvid,epId} = await partInfo(row,signal);
        return {cid,aid,bvid,epId};
    }
    async function resolve(row,policy,signal,captured) {
        const mux = policy.mode === 'mkv';
        const comments = policy.mode === 'ass' || mux && policy.comments !== false;
        const subtitles = mux && policy.subtitles;
        const owner = row.bvid ? {bvid:row.bvid} : {aid:row.aid};
        const {duration,dimension,...source} = row.epId && !comments && !subtitles ? row : await partInfo(row,signal);
        const {cid,aid} = source;
        const finish = (result,info) => {
            if (subtitles) result.subtitleSource = source;
            if (!comments) return result;
            const video = info?.dash?.video?.find(v=>Number(v.id) === result.quality) || dimension;
            return {...result,danmaku:{cid,aid,width:video?.width,height:video?.height,
                duration:Number(info?.timelength)/1000 || Number(info?.dash?.duration) || Number(duration) || 0}};
        };
        if (policy.mode === 'ass') return finish({files:[]});
        if (policy.mode === 'mkv') policy = {...policy,mode:'full'};
        if (captured && String(captured.cid) === String(row.cid) && captured.at > Date.now()-90000) {
            const ready = select(guarded(captured),policy);
            const codecFits = !policy.codec || policy.codec === 'auto' || policy.mode === 'audio' || ready?.codec === policy.codec;
            const soundFits = policy.mode === 'video' || (policy.audio === 'best' ? ready?.audioCodec === 'FLAC' : /AAC/.test(ready?.audioCodec));
            const cap = Number(policy.quality) || 127;
            const expected = captured.tiers?.filter(q=>q <= cap);
            // A partial player menu cannot establish what the account can download at another tier.
            if (ready && codecFits && soundFits && (policy.mode === 'audio' || ready.quality === cap ||
                expected?.length && ready.quality === Math.max(...expected))) return finish({...ready,cached:true},captured);
        }
        const params = {qn:Number(policy.quality) || 127,fnver:0,fnval:4048,fourk:1};
        if (cid) params.cid = cid;
        let info;
        if (row.epId) {
            params.ep_id = row.epId;
            info = guarded(await request('/pgc/player/web/v2/playurl',params,signal));
            if (!select(info,policy))
                info = guarded(await request('/pgc/player/web/playurl',params,signal));
        } else {
            Object.assign(params,owner);
            for (let attempt = 0; ; attempt++) {
                try { info = guarded(await request('/x/player/wbi/playurl',await signed(params,signal),signal)); break; }
                catch (error) {
                    if (error.code !== -352 || attempt) throw error;
                    key = null;
                }
            }
        }
        const result = select(info,policy);
        if (!result) throw Object.assign(new Error('batchNoTracks'),{kind:'skipped'});
        return finish(result,info);
    }
    async function playerInfo(params,signal) {
        // Only subtitle lookup needs the AV number when the player exposes just
        // the episode ID and CID. Never infer it from the season's latest episode.
        let owner;
        if (!params.aid && !params.bvid) {
            if (!params.ep_id || !params.cid) throw failure(-404);
            const ep = await episode(params.ep_id,signal,params.cid);
            if ((typeof ep.aid === 'string' || Number.isSafeInteger(ep.aid)) && /^[1-9]\d{0,18}$/.test(ep.aid))
                owner = {aid:String(ep.aid)};
            else if (typeof ep.bvid === 'string' && /^BV[a-zA-Z0-9]{1,30}$/.test(ep.bvid))
                owner = {bvid:ep.bvid};
            else throw failure(-404);
        }
        const result = await request('/x/player/wbi/v2',await signed({...params,...owner},signal),signal);
        if (owner?.aid && result?.aid != null && String(result.aid) !== owner.aid ||
            owner?.bvid && result?.bvid != null && result.bvid !== owner.bvid) throw failure(-404);
        return result;
    }
    return {catalog,resolve,select,player:playerInfo,subtitleSource};
})();
