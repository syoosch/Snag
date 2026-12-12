'use strict';

// Current video danmaku only. Keep requests in the offscreen document, where
// fetchPart already scopes Bilibili headers and the browser's credentials.
globalThis.BiliDanmaku = (() => {
    const api = 'https://api.bilibili.com/x/v2/dm/web/', origin = 'https://www.bilibili.com';
    const maxSegments = 240, maxEntries = 100000;
    const maxPacket = 4 * 1024 * 1024, maxBytes = 32 * 1024 * 1024;
    const utf8 = new TextDecoder('utf-8',{fatal:true}), prefix = new TextDecoder();
    const failed = () => new Error('mediaDanmakuFailed');
    const large = () => new Error('mediaDanmakuLarge');
    const unavailable = () => new Error('mediaDanmakuUnavailable');
    function apiError(code,message = '') {
        if ([412,429,-412,-429,-352,-509,-799].includes(code) || /频繁|请求过多|rate limit/i.test(message))
            return Object.assign(new Error('mediaDanmakuLimited'),{kind:'limited',code});
        if ([401,403,404,410,451,-101,-102,-104,-400,-403,-404,-10403,6002003,6002004,10015002].includes(code) ||
            /无权|权限不足|未登录|仅限.*会员|地区限制|版权限制|已失效|不存在|已删除|未购买|已关闭|forbidden|access denied/i.test(message))
            return unavailable();
        return failed();
    }
    function normalize(error,signal) {
        signal?.throwIfAborted();
        return ['mediaDanmakuUnavailable','mediaDanmakuLimited','mediaDanmakuLarge'].includes(error.message) ? error : failed();
    }
    async function request(params,index,signal,remaining) {
        signal?.throwIfAborted();
        const url = api + (index ? 'seg.so' : 'view') + params + (index ? '&segment_index=' + index : '');
        const timeout = AbortSignal.timeout(20000);
        const active = signal ? AbortSignal.any([signal,timeout]) : timeout;
        const headers = {referer:origin+'/',origin};
        let response;
        try { response = await fetchPart({url,headers},{url},active); }
        catch (error) {
            signal?.throwIfAborted();
            // An empty segment can be a bodyless 304 even for an uncached GET.
            if (index && error.sourceFailure?.status === 304) return new Uint8Array();
            throw apiError(error.sourceFailure?.status);
        }
        if (index && response.status === 304) return new Uint8Array();
        if (response.status !== 200) throw apiError(response.status);
        const reader = response.body.getReader();
        const type = response.headers.get('content-type') || '';
        const limit = Math.min(remaining,maxPacket);
        let bytes = new Uint8Array(65536), length = 0;
        try {
            if (response.redirected || /^text\/html/i.test(type)) throw unavailable();
            if (Number(response.headers.get('content-length')) > limit) throw large();
            // Cap decoded bytes too. Content-Length may be compressed or absent.
            for (;;) {
                active.throwIfAborted();
                const {done,value} = await reader.read();
                if (done) break;
                if (length+value.length > limit) throw large();
                if (length+value.length > bytes.length) {
                    const next = new Uint8Array(Math.min(limit,Math.max(bytes.length*2,length+value.length)));
                    next.set(bytes);
                    bytes = next;
                }
                bytes.set(value,length);
                length += value.length;
            }
        } finally { await reader.cancel().catch(() => {}); }
        bytes = bytes.subarray(0,length);
        // Bilibili can send an API error with a successful HTTP status.
        const start = prefix.decode(bytes.subarray(0,64));
        if (/^\s*<(?:!doctype\s+html|html\b)/i.test(start)) throw unavailable();
        if (/json/i.test(type) || /^\s*\{\s*"/.test(start)) {
            const error = JSON.parse(utf8.decode(bytes));
            throw apiError(Number(error.code),error.message);
        }
        if (type && !/^application\/(octet-stream|(?:x-)?protobuf)\b/i.test(type)) throw failed();
        return bytes;
    }

    // Only the protobuf fields used by DmWebViewReply and DmSegMobileReply.
    // Never round an int64 danmaku ID through a JavaScript Number.
    function* fields(bytes) {
        if (!(bytes instanceof Uint8Array)) throw failed();
        let offset = 0, count = 0;
        function varint() {
            let n = 0n;
            for (let shift = 0; shift <= 63; shift += 7) {
                const byte = bytes[offset++];
                if (byte === undefined || (shift === 63 && byte > 1)) throw failed();
                n |= BigInt(byte & 127) << BigInt(shift);
                if (byte < 128) return n;
            }
        }
        while (offset < bytes.length) {
            if (++count > 32768) throw large();
            const key = Number(varint());
            if (key < 8 || key > 0xffffffff) throw failed();
            const number = key >>> 3, wire = key & 7;
            if (wire === 0) yield [number,varint()];
            else {
                if (![1,2,5].includes(wire)) throw failed();
                const size = wire === 2 ? Number(varint()) : wire === 1 ? 8 : 4;
                if (size > bytes.length-offset) throw failed();
                if (wire === 2) yield [number,bytes.subarray(offset,offset+size)];
                offset += size;
            }
        }
    }
    function integer(value) {
        if (typeof value !== 'bigint') throw failed();
        return Number(value);
    }
    function string(value) {
        if (!(value instanceof Uint8Array)) throw failed();
        if (value.length > 65536) throw large();
        return utf8.decode(value);
    }
    function segmentCount(bytes) {
        let total;
        for (const [field,value] of fields(bytes)) {
            if (field === 1 && integer(value)) throw unavailable();
            if (field === 4) {
                for (const [key,n] of fields(value)) if (key === 2) total = integer(n);
            }
        }
        if (total === undefined) throw failed();
        return total;
    }
    function entry(bytes) {
        const item = {id:'',time:0,mode:1,size:25,color:0xffffff,text:'',ctime:0,pool:0,midHash:'',weight:0};
        for (const [field,value] of fields(bytes)) {
            switch (field) {
                case 1:
                    if (typeof value !== 'bigint') throw failed();
                    item.id ||= String(value);
                    break;
                case 2: item.time = integer(value); break;
                case 3: item.mode = integer(value); break;
                case 4: item.size = integer(value); break;
                case 5: item.color = integer(value); break;
                case 6: item.midHash = string(value); break;
                case 7: item.text = string(value); break;
                case 8: item.ctime = integer(value); break;
                case 9: item.weight = integer(value); break;
                case 11: item.pool = integer(value); break;
                case 12: item.id = string(value) || item.id; break;
            }
        }
        if (!/^[1-9]\d{0,19}$/.test(item.id) || item.time > 0x7fffffff || item.mode > 0x7fffffff ||
            item.size > 0x7fffffff || item.color > 0xffffffff || item.weight > 0x7fffffff ||
            item.pool > 0x7fffffff || !Number.isSafeInteger(item.ctime)) throw failed();
        if (!/^[\da-f]{1,32}$/i.test(item.midHash)) item.midHash = '';
        return item;
    }
    function append(bytes,items) {
        let recognized = !bytes.length;
        for (const [field,value] of fields(bytes)) {
            if (field === 2 && integer(value)) throw unavailable();
            if ([1,2,3,5].includes(field)) recognized = true;
            if (field !== 1) continue;
            const item = entry(value);
            if (item.text && !items.has(item.id)) items.set(item.id,item);
            if (items.size > maxEntries) throw large();
        }
        if (!recognized) throw failed();
    }
    function validId(value) {
        return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,18}$/.test(value);
    }
    async function read({cid,aid,duration} = {},signal,onProgress) {
        signal?.throwIfAborted();
        if (!validId(cid)) throw unavailable();
        const hasAid = validId(aid);
        const params = '?type=1&oid=' + cid + (hasAid ? '&pid=' + aid : '');
        const estimate = Number.isFinite(duration) && duration > 0 ? Math.ceil(duration/360) : 0;
        let remaining = maxBytes, total;
        try {
            const view = await request(params,0,signal,remaining);
            remaining -= view.length;
            total = segmentCount(view);
            // Without pid, view may report a fixed 100 even for short videos.
            if (!hasAid && total === 100) {
                if (!estimate) throw unavailable();
                total = estimate;
            }
        } catch (error) {
            const reason = normalize(error,signal);
            if (!estimate || reason.message !== 'mediaDanmakuFailed') throw reason;
            total = estimate;
        }
        if (total > maxSegments) throw large();
        const items = new Map();
        onProgress?.(0,total);
        for (let index = 1; index <= total; index++) {
            try {
                const bytes = await request(params,index,signal,remaining);
                remaining -= bytes.length;
                append(bytes,items);
            } catch (error) { throw normalize(error,signal); }
            onProgress?.(index,total);
        }
        signal?.throwIfAborted();
        return [...items.values()].sort((a,b) => a.time-b.time);
    }
    return {read};
})();
