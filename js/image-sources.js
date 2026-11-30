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
    return {address,variant,needsReferrer};
})();
