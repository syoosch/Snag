'use strict';

// A candidate is a link, not a capture. Only a save or an explicit original preview may open it.
globalThis.SnagImageSources = (() => {
    function address(value,base) {
        if (!value || typeof value !== 'string') return '';
        try {
            const u = new URL(value,base);
            if (!/^https?:$/.test(u.protocol) || u.username || u.password) return '';
            u.hash = '';
            return u.href;
        } catch { return ''; }
    }
    function variant(url) {
        const u = new URL(url);
        const path = u.pathname;
        if (path.startsWith('/hashflags/') && (u.origin==='https://abs.twimg.com' || u.origin==='https://pbs.twimg.com'))
            return {key:u.href,rank:0,decoration:true};
        if (u.origin === 'https://pbs.twimg.com' && path.startsWith('/media/')) {
            const legacy = /:(small|medium|large|thumb|orig)$/.exec(path);
            if (legacy) u.pathname = path.slice(0,-legacy[0].length);
            const name = legacy?.[1] || u.searchParams.get('name');
            if (legacy) {
                const ext=/\.(png|jpe?g|webp|gif)$/i.exec(u.pathname);
                if (ext) { u.pathname=u.pathname.slice(0,-ext[0].length); u.searchParams.set('format',ext[1]); }
            }
            u.searchParams.set('name','orig');
            const original=u.href;
            u.searchParams.delete('name'); u.searchParams.delete('format');
            u.pathname=u.pathname.replace(/\.(?:png|jpe?g|webp|gif|avif)$/i,'');
            return {key:u.href,original,rank:({thumb:150,small:680,medium:1200,large:2048,orig:Infinity})[name] || parseInt(name) || 0};
        }
        if (u.origin === 'https://hdslb.com' || u.hostname.endsWith('.hdslb.com')) {
            const cut = /(\.(?:jpe?g|png|webp|gif|avif|bmp))@([\d!_][^/]*|(?:progressive|q_\d{1,3})?\.(?:webp|avif|jpe?g|png|gif))$/i.exec(path);
            if (cut) u.pathname = path.slice(0,cut.index)+cut[1];
            // Numbered image hosts serve the same /bfs/ uploads. Keep the actual URL for requests.
            const key = /^i\d+\.hdslb\.com$/.test(u.hostname) && u.pathname.startsWith('/bfs/') ? 'bili:'+u.pathname+u.search : u.href;
            const width = cut && /(?:^|_)(\d+)w/i.exec(cut[2]);
            const rank = !cut ? Infinity : width ? Number(width[1]) : /^[a-z.]/i.test(cut[2]) ? Number.MAX_SAFE_INTEGER : 1;
            return {key,original:u.href,rank,decoration:path.startsWith('/bfs/garb/')};
        }
        if (needsReferrer(u)) {
            const part = /\/(?:img-original|img-master|custom-thumb)\/img\/(.+\/\d+_p\d+)(?:_[\w-]+)?\.\w+$/i.exec(path);
            if (part) return {key:u.origin+'/art/'+part[1]+u.search,cropped:path.startsWith('/c/') || path.includes('/custom-thumb/'),
                rank:path.startsWith('/img-original/') ? Infinity : 0};
        }
        let rank=0;
        for (const name of ['w','width','h','height']) {
            const value=u.searchParams.get(name);
            if (/^[1-9]\d{0,4}$/.test(value)) {
                rank=Math.max(rank,Number(value)); u.searchParams.delete(name);
            }
        }
        return {key:u.href,rank};
    }
    function needsReferrer(u) { return u.origin==='https://i.pximg.net'; }

    // Keep captions for identification even when they are too generic for a filename.
    const genericCaption = /^(?:images?|img|photos?|photographs?|pictures?|illustrations?|gif|图像|图象|图片|照片|插图|配图|圖像|圖片|插圖|配圖)(?:[\s_.:#()/-]*\d+(?:\s*(?:of|\/)\s*\d+)?[\s)]*)?$/iu;
    function description(candidates) {
        for (const value of candidates) {
            const text = value?.trim();
            if (text && /[\p{L}\p{N}]/u.test(text) && !/^\d+$/u.test(text.normalize('NFKC')) && !genericCaption.test(text.normalize('NFKC'))) return text;
        }
        return '';
    }
    function dispositionName(header) {
        if (!header) return '';
        let plain = '', extended = '';
        const params = /;\s*([\w*-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/g;
        for (const [,key,quoted,unquoted] of header.matchAll(params)) {
            const value = quoted?.replace(/\\(["\\])/g,'$1') ?? unquoted.trim();
            if (key.toLowerCase() === 'filename') plain ||= value;
            if (key.toLowerCase() === 'filename*') {
                const utf8 = /^utf-8'[^']*'(.+)$/i.exec(value);
                if (utf8) {
                    try { extended = decodeURIComponent(utf8[1]); } catch { /* Use the plain parameter. */ }
                }
            }
        }
        return (extended || plain).split(/[\\/]/).pop().trim();
    }
    const imageExtensions = /^(?:jpe?g|jfif|png|apng|webp|avif|gif|svg|ico|bmp|tiff?|jxl|hei[cf])$/i;
    function extension(value) {
        const ext = (value || '').toLowerCase();
        if (!imageExtensions.test(ext)) return '';
        return ({jpeg:'jpg',jfif:'jpg',tif:'tiff'})[ext] || ext;
    }
    function isImage(type,ext) {
        const mime = (type || '').split(';',1)[0].trim().toLowerCase();
        if (mime.startsWith('image/')) return true;
        const generic = /^(?:\*\/\*|application\/\*|(?:application|binary)\/octet-stream|application\/(?:binary|download|unknown)|unknown|binary)?$/.test(mime);
        return generic && !!extension(ext);
    }
    function suffixOf(name) { return name.match(/\.([a-z\d]{1,8})$/i)?.[1] || ''; }
    function stemOf(name) {
        const suffix = suffixOf(name);
        return extension(suffix) || /^(?:php|aspx?|ashx|cgi|jsp|do|exe|html?)$/i.test(suffix)
            ? name.slice(0,-suffix.length-1) : name;
    }
    function filename({url,serverName = '',description:caption,pageTitle,type,ext,fallback = 'image',prefix = ''}) {
        let leaf = '', format = '';
        if (/^https?:\/\//i.test(url || '')) {
            const link = new URL(url);
            leaf = link.pathname.split('/').pop();
            try { leaf = decodeURIComponent(leaf); } catch { /* A literal or malformed percent stays literal. */ }
            if (link.hostname === 'pbs.twimg.com') leaf = leaf.replace(/:(?:thumb|small|medium|large|orig)$/i,'');
            format = extension(link.searchParams.get('format'));
        }
        const urlStem = stemOf(leaf);
        const generic = /^(?:images?|img|photos?|pictures?|media|files?|download|original|large|medium|small|thumb|thumbnail)$/i.test(urlStem);
        const urlName = !generic && /[\p{L}\p{N}]/u.test(urlStem) ? leaf : '';
        const page = description([pageTitle]);
        const source = (stemOf(serverName).trim().replace(/^\.+/,'') && serverName) || urlName || description([caption]) ||
            (!/^(?:null$|untitled$|about:blank$|https?:\/\/)/i.test(page) && page) || fallback;
        if (!source) return '';
        const actual = /^image\//i.test(type || '') && extension(SnagFormat.extension({type}));
        const suffix = actual || extension(suffixOf(serverName)) || format || extension(ext) || extension(suffixOf(leaf));
        const ending = suffix ? '.' + suffix : '';
        let stem = (prefix + stemOf(source)).replace(/[<>:"/\\|?*%\u0000-\u001f\u007f]/g,'_')
            .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim().replace(/^\.+/,'');
        if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
        stem = stem.slice(0,150-ending.length).replace(/[\s.]+$/,'');
        return (stem || 'image') + ending;
    }
    return {address,variant,needsReferrer,description,dispositionName,filename,isImage};
})();
