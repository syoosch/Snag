'use strict';

const SidebarImages = (() => {
    const measured = new Map();
    const variant = SnagImageSources.variant;
    const formats = ['GIF','JPG','PNG','WEBP','AVIF','SVG','ICO','BMP','TIFF','JXL','HEIC'];
    function format(record,measuredType) {
        const type = [measuredType,record.responseType,record.type].find(mime=>/^image\/(?!\*)/i.test(mime || ''));
        if (type) return SnagFormat.extension({type}).toUpperCase();
        const ext=SnagFormat.extension({url:record.url}).toUpperCase();
        const normalized=({JPEG:'JPG',TIF:'TIFF'})[ext] || ext;
        return formats.includes(normalized) ? normalized : '';
    }
    function remember(map,key,value) {
        map.set(key,value);
        if (map.size > 2500) map.delete(map.keys().next().value);
    }
    function measure(url,values) {
        const prior = measured.get(url) || {};
        if (!Object.entries(values).some(([k,v])=>(v || k==='savedName') && prior[k]!==v)) return;
        remember(measured,url,{...prior,...values});
        scheduleRender();
    }
    function observe(frame) {
        frame.imageHistory ||= new Map();
        for (const item of frame.items) {
            if (item.kind!=='image' || !item.current) continue;
            remember(frame.imageHistory,item.current,item);
        }
    }
    function catalog(groups,frames,pickedKey) {
        const images = groups.filter(g=>g.kind==='image');
        if (!images.length) return groups;
        const roots = new Map(), versions = new Map(), observed = new Map(), live = new Map(), display = new Map(), placeholders = new Set();
        function key(url) {
            if (!versions.has(url)) versions.set(url,variant(url));
            return versions.get(url).key;
        }
        function root(k) {
            let parent = k;
            while (roots.has(parent)) parent = roots.get(parent);
            if (k!==parent) roots.set(k,parent);
            return parent;
        }
        function join(a,b) {
            a=root(a); b=root(b);
            if (a!==b) roots.set(b,a);
        }
        for (const frame of frames.values()) {
            for (const [url,item] of frame.imageHistory || []) {
                observed.set(url,item);
                if (!item.placeholder) for (const link of [...(item.candidates || []),...(item.aliases || [])]) join(key(url),key(link));
                for (const link of item.placeholders || []) placeholders.add(link);
            }
            for (const p of frame.items) {
                if (p.kind!=='image' || !p.current) continue;
                display.set(p.current,Math.max(display.get(p.current) || 0,p.displayEdge || 0));
                const prev = live.get(p.current);
                if (!prev || p.key===pickedKey || prev.key!==pickedKey && p.role==='img' && prev.role!=='img') live.set(p.current,p);
            }
        }
        const buckets = new Map();
        for (const g of images) for (const t of g.tracks) {
            const url = t.record.url;
            if (placeholders.has(url) && !live.has(url)) continue;
            const id = t.record.inline ? g.key : root(key(url));
            let group = buckets.get(id);
            if (!group) {
                group = {key:'image:'+id,kind:'image',tracks:[],originals:[],order:Infinity};
                buckets.set(id,group);
            }
            const point = t.record.inline ? g.point : live.get(url);
            const info = point || observed.get(url);
            if (point) {
                const order = (point.frameId || 0)*1000000 + (point.order || 0);
                if (!group.point || point.key===pickedKey || group.point.key!==pickedKey && order<group.order) {
                    group.point=point; group.order=order;
                }
            }
            const version = t.record.inline ? {} : versions.get(url);
            if (version?.original && version.original!==url) group.originals.push(version.original);
            if (info) {
                if (info.title) group.imageTitle ||= info.title;
                if (info.imageDescription) group.imageDescription ||= info.imageDescription;
                group.displayEdge=Math.max(group.displayEdge || 0,display.get(url) || info.displayEdge || 0);
                group.ui ||= info.ui;
                group.originals.push(...(info.candidates || []));
            }
            if (version?.original===url) group.originals.push(url);
            const meta = measured.get(t.record.inline ? g.key : url) || {};
            const savedHere = meta.savedPage === sourcePageUrl;
            t.image = {width:meta.width || info?.width || 0,height:meta.height || info?.height || 0,
                type:meta.type || t.record.responseType || t.record.type,
                format:format(t.record,meta.type),cropped:!!version?.cropped,decoration:!!version?.decoration,
                size:meta.size || t.record.size || 0,rank:version?.rank || 0,protectedPreview:meta.protectedPreview,
                savedName:savedHere ? meta.savedName : undefined,savedExt:savedHere ? meta.savedExt : undefined};
            group.tracks.push(t);
        }
        for (const g of buckets.values()) {
            g.originals = [...new Set(g.originals)];
            const priority = t => { const i=g.originals.indexOf(t.record.url); return i<0 ? 0 : 100-i; };
            g.tracks.sort((a,b)=>{
                const left=a.image.width*a.image.height,right=b.image.width*b.image.height;
                return Number(a.image.cropped)-Number(b.image.cropped) || (left && right && right-left) || priority(b)-priority(a) || b.image.rank-a.image.rank ||
                    right-left || b.image.size-a.image.size;
            });
            const best = g.tracks[0], idx=g.originals.indexOf(best.record.url);
            if (idx>=0) g.originals.length=idx;
            const captured=new Set(g.tracks.map(t=>t.record.url));
            const originalsSeen=new Set(g.tracks.filter(t=>t.image.rank===Infinity).map(t=>key(t.record.url)));
            g.originals=g.originals.filter(url=>{
                if (captured.has(url)) return false;
                const id=key(url);
                if (versions.get(url).rank!==Infinity) return true;
                if (originalsSeen.has(id)) return false;
                originalsSeen.add(id);
                return true;
            }).slice(0,4);
            g.noise = noise(g,best);
        }
        return groups.filter(g=>g.kind!=='image').concat([...buckets.values()]);
    }
    function noise(group,track) {
        const {width:w,height:h,size,format} = track.image;
        const small=Math.min(w,h), large=Math.max(w,h);
        const path = track.record.inline ? '' : new URL(track.record.url).pathname;
        const display=group.displayEdge || 0;
        const compact=display>0 && display<=48;
        const icon=/(?:^|[^\p{L}\d])(?:avatars?|badges?|icons?|buttons?|emoji|emotes?|emoticons?|favicon|spacer|placeholders?|tracking|sprites?)(?:$|[^\p{L}\d])|头像|徽章|表情包小图/iu;
        if (format==='ICO' || /(?:^|\/)favicon(?:[._/-]|$)|\.ico$/i.test(path)) return true;
        if (track.image.decoration || /\/(?:bfs\/face|profile_images|user-profile|emote|emoji)\//i.test(path)) return true;
        const ui=group.ui || icon.test(path);
        if (ui && (compact || large>0 && large<=192 || format==='SVG' && (!display || display<=300))) return true;
        if (large>0 && large<=192 && icon.test(group.imageTitle || '')) return true;
        if (format==='GIF' && (group.imageTitle || large>=64) && small>=16 && large/small<10) return false;
        if (compact && (format==='SVG' || large>0 && large<=192 && (!group.imageTitle || small/large>=0.8))) return true;
        if (small>0 && (large<=64 || !group.point && large<=96 || small<=12 && large/small>=10 || small<=32 && large/small>=24)) return true;
        if (format==='SVG' && (large>0 ? large<=96 : !group.point && size>0 && size<2048)) return true;
        return !large && size>0 && (size<=120 || !group.point && size<700 && format!=='GIF');
    }
    function urls(group) {
        return [...new Set([...(group.originals || []),...group.tracks.map(t=>t.record.url)])];
    }
    function naming(group,track) {
        const frame = frames.get(group.point?.frameId ?? track.record.frameId);
        const pageTitle = SnagImageSources.description([frame?.imagePageTitle,frames.get(0)?.imagePageTitle,
            track.record.fromPage ? undefined : track.record.title]);
        return {description:group.point?.imageDescription || group.imageDescription,pageTitle,fallback:i18n.sideImages};
    }
    function facts(track) {
        const m=track.image;
        return [m?.width && m.height && m.width+' × '+m.height,m?.format,m?.size && bytes(m.size)].filter(Boolean);
    }
    function compare(a,b,sort = $id('image-sort').value) {
        const x=a.tracks[0].image,y=b.tracks[0].image;
        const area = y.width*y.height-x.width*x.height;
        if (sort==='size') return y.size-x.size || area || a.order-b.order;
        if (sort==='pixels') return area || y.size-x.size || a.order-b.order;
        return a.order-b.order || area || y.size-x.size;
    }
    function matches(group) {
        const {width,height,format}=group.tracks[0].image;
        return (!$id('image-format').value || $id('image-format').value===format) &&
            Math.max(width,height)>=Number($id('image-min').value);
    }
    return {formats,observe,catalog,measure,urls,naming,facts,compare,matches,reset:()=>measured.clear()};
})();
