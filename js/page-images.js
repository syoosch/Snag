'use strict';

globalThis.SnagPageImages = (() => {
    const web = value => SnagImageSources.address(value,document.baseURI);
    const attributes = ['data-original','data-original-src','data-full','data-full-src','data-full-url','data-large','data-large-file','data-zoom-image','data-src','data-lazy-src'];
    const suffix = /\.(?:jpe?g|png|webp|gif|avif|bmp|svg|ico|jxl|tiff?)(?:$|[?#@])/i;
    const previous = new WeakMap(), metadataCache = new WeakMap();
    const uiHint = value => /avatar|badge|emote|emoji|favicon|(?:^|[\s_-])icons?(?:$|[\s_-])|头像|徽章/i.test(value || '');
    function srcset(value) {
        const entries=[];
        // Read URL tokens whole: a data URL or CDN query can itself contain commas.
        const tokens=/[^\t\n\f\r ,][^\t\n\f\r ]*/gy;
        let pos=0;
        while (pos<value.length) {
            while (pos<value.length && /[\s,]/.test(value[pos])) pos++;
            tokens.lastIndex=pos;
            const match=tokens.exec(value);
            if (!match) break;
            const token=match[0]; pos=tokens.lastIndex;
            let descriptor='';
            if (!token.endsWith(',')) {
                const comma=value.indexOf(',',pos), end=comma<0 ? value.length : comma;
                descriptor=value.slice(pos,end).trim(); pos=end+1;
            }
            const url=web(token.replace(/,+$/,''));
            if (url && (!descriptor || /^\d*\.?\d+[wx]$/.test(descriptor))) entries.push({url,descriptor,weight:parseFloat(descriptor) || 1});
        }
        return entries;
    }
    function pixivOriginals() {
        const result = new Map();
        for (const meta of document.querySelectorAll('meta[name="preload-data"],script[type="application/json"][id*="preload"]')) {
            const text = meta.content || meta.textContent;
            if (!text || text.length > 3_000_000) continue;
            let cached = metadataCache.get(meta);
            if (cached?.text !== text) {
                const links = [];
                try {
                    const data = JSON.parse(text);
                    for (const work of Object.values(data.illust || {})) {
                        for (const page of [work,...(Array.isArray(work.pages) ? work.pages : [])]) {
                            const url = web(page?.urls?.original);
                            if (url && SnagImageSources.needsReferrer(new URL(url)) && new URL(url).pathname.includes('/img-original/')) links.push(url);
                        }
                    }
                } catch { /* This page may use a different metadata schema. */ }
                cached = {text,links}; metadataCache.set(meta,cached);
            }
            for (const url of cached.links) result.set(SnagImageSources.variant(url).key,url);
        }
        return result;
    }
    function backgrounds(node,includeLocal=false) {
        if (!(node instanceof HTMLElement) || /^(SCRIPT|STYLE|LINK|META|HEAD|SOURCE|NOSCRIPT|TEMPLATE)$/.test(node.tagName) || node.hasAttribute('data-snag-outline')) return [];
        const css = getComputedStyle(node).backgroundImage;
        if (!css.includes('url(')) return [];
        return [...new Set(Array.from(css.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)/g),m=>{
            const value=m[1] || m[2] || m[3];
            return includeLocal && /^(?:data:image\/|blob:)/i.test(value) ? value : web(value);
        }).filter(Boolean))];
    }
    // An ancestor class can change a descendant's background (e.g. ".expanded .cover").
    function backgroundRules(root) {
        const ancestors = new Map(), imageVariables = new Set(), visited = new Set();
        let opaque = false;
        function read(sheet) {
            if (!sheet || visited.has(sheet)) return;
            visited.add(sheet);
            let rules;
            try { rules=sheet.cssRules; } catch { opaque=true; return; }
            for (const rule of rules || []) {
                if (rule.styleSheet) read(rule.styleSheet);
                if (rule.cssRules) read(rule);
                if (!rule.selectorText || !rule.style) continue;
                if ([...rule.style].some(name=>name.startsWith('--') && /(?:url|var)\(/i.test(rule.style.getPropertyValue(name))))
                    for (const [token] of rule.selectorText.matchAll(/[.#][\w-]+/g)) imageVariables.add(token);
                if (!(rule.style.background || rule.style.backgroundImage)) continue;
                for (const selector of rule.selectorText.split(',')) {
                    const subject = /^(.*)[\s>+~]([^\s>+~]+)$/.exec(selector.trim());
                    if (!subject) continue;
                    for (const [token] of subject[1].matchAll(/[.#][\w-]+/g)) {
                        if (!ancestors.has(token)) ancestors.set(token,new Set());
                        ancestors.get(token).add(subject[2]);
                    }
                }
            }
        }
        for (const sheet of [...(root.styleSheets || []),...(root.adoptedStyleSheets || [])]) read(sheet);
        return {ancestors,imageVariables,opaque};
    }
    function backgroundIndex(schedule,signal) {
        const known = new Map(), dirty = new Set([document]), targets = new Set(), rules = new WeakMap();
        const opaqueTargets = new Set(), priorBackgrounds = new Set();
        let states = new WeakMap(), settleTimer, firstChange=0;
        const state = (id,classes) => JSON.stringify([id || '',classes || '']);
        function invalidate(root) { rules.delete(root); states=new WeakMap(); dirty.add(root); }
        function changedChildren(parent) {
            for (let el=parent; el; el=el.parentElement) states.delete(el);
        }
        function flushOpaque(loaded=false) {
            clearTimeout(settleTimer);
            for (const node of opaqueTargets) {
                if (!node.isConnected) continue;
                const seen=states.get(node) || new Set(), current=state(node.id,node.getAttribute('class'));
                if (loaded || !seen.has(current)) {
                    dirty.add(node); seen.add(current); states.set(node,seen);
                    if (seen.size>8) seen.delete(seen.values().next().value);
                } else {
                    for (const el of priorBackgrounds) if (node.contains(el)) targets.add(el);
                }
            }
            opaqueTargets.clear();
            schedule?.();
        }
        signal?.addEventListener('abort',()=>clearTimeout(settleTimer),{once:true});
        function attribute(node,name,old) {
            if (name==='style') {
                const declarations = text => (text || '').match(/(?:^|;)\s*(?:background(?:-image)?\s*:[^;]*|--[\w-]+\s*:[^;]*(?:url|var)\([^;]*)/gi)?.join(';') || '';
                const before=declarations(old), after=declarations(node.getAttribute('style'));
                if (before===after) return false;
                if (/(?:^|;)\s*--/.test(before+';'+after)) dirty.add(node);
            } else if (node.childElementCount) {
                const root=node.getRootNode();
                if (!rules.has(root)) rules.set(root,backgroundRules(root));
                const {ancestors,imageVariables,opaque}=rules.get(root);
                const previous=(old || '').split(/\s+/), current=(node.getAttribute(name) || '').split(/\s+/);
                const tokens = previous.filter(t=>!current.includes(t)).concat(current.filter(t=>!previous.includes(t)));
                const subjects=new Set();
                for (const token of tokens) {
                    const selector=(name==='id' ? '#' : '.')+token;
                    if (imageVariables.has(selector)) dirty.add(node);
                    for (const subject of ancestors.get(selector) || []) subjects.add(subject);
                }
                for (const subject of subjects) {
                    try { for (const el of node.querySelectorAll(subject)) targets.add(el); }
                    catch { dirty.add(node); } // Complex selectors are resolved by the browser.
                }
                if (opaque) {
                    // Cross-origin sheets hide their selectors. Reconcile a settled state once,
                    // or immediately if the browser actually fetched a new CSS image.
                    if (!states.has(node)) states.set(node,new Set([state(name==='id' ? old : node.id,name==='class' ? old : node.getAttribute('class'))]));
                    if (!opaqueTargets.size) firstChange=performance.now();
                    opaqueTargets.add(node);
                    clearTimeout(settleTimer);
                    settleTimer=setTimeout(flushOpaque,Math.min(400,Math.max(0,1500-(performance.now()-firstChange))));
                }
            }
            targets.add(node);
            return true;
        }
        function cssLoaded(entries) {
            if (opaqueTargets.size && entries.some(e=>e.initiatorType==='css' && (!e.contentType || e.contentType.startsWith('image/')))) flushOpaque(true);
        }
        function prune() {
            let changed=false;
            for (const node of known.keys()) if (!node.isConnected) { known.delete(node); changed=true; }
            for (const node of priorBackgrounds) if (!node.isConnected) priorBackgrounds.delete(node);
            for (const node of opaqueTargets) if (!node.isConnected) opaqueTargets.delete(node);
            return changed;
        }
        function update() {
            let changed=false;
            const inspect = node => {
                const urls = backgrounds(node), old=known.get(node) || [];
                if (old.length===urls.length && old.every((url,i)=>url===urls[i])) return;
                changed=true;
                if (urls.length) { known.set(node,urls); priorBackgrounds.add(node); }
                else known.delete(node);
            };
            for (const root of dirty) {
                if (!root.isConnected || root.parentElement?.closest('[data-snag-outline]')) continue;
                let parent = root.parentNode;
                while (parent && !dirty.has(parent)) parent = parent.parentNode;
                if (parent) continue;
                if (root.nodeType === 1) targets.add(root);
                for (const node of root.querySelectorAll('*')) targets.add(node);
            }
            dirty.clear();
            for (const node of targets) if (node.isConnected) inspect(node);
            targets.clear();
            return changed;
        }
        return {dirty,known,targets,invalidate,changedChildren,attribute,cssLoaded,prune,update};
    }
    // naturalWidth is density-corrected for w and Nx sources. Read the loaded bitmap without reopening its URL.
    function pixelSizes(changed,signal) {
        const cache=new WeakMap(), waiting=new Set();
        let reading=false;
        async function read() {
            if (reading) return;
            reading=true;
            try {
                for (const node of waiting) {
                    waiting.delete(node);
                    const entry=cache.get(node);
                    if (signal.aborted || !node.isConnected || node.currentSrc!==entry.url) continue;
                    try {
                        const bitmap=await createImageBitmap(node);
                        entry.width=bitmap.width; entry.height=bitmap.height; bitmap.close();
                        if (!signal.aborted && node.currentSrc===entry.url) changed();
                    } catch { /* A sidebar preview can still measure this format. */ }
                }
            } finally { reading=false; }
        }
        signal.addEventListener('abort',()=>waiting.clear(),{once:true});
        return (node,url)=>{
            if (cache.get(node)?.url!==url) {
                cache.set(node,{url}); waiting.add(node); read();
            }
            return cache.get(node);
        };
    }
    function labels(node) {
        const candidates = [node.getAttribute('alt'),node.getAttribute('aria-label'),node.getAttribute('title'),
            node.closest('figure')?.querySelector('figcaption')?.textContent];
        // The noise classifier uses the original label, even when it is too generic for a filename.
        return {title:(candidates.find(Boolean) || '').trim().slice(0,160),
            imageDescription:SnagImageSources.description(candidates).replace(/\s+/g,' ').slice(0,160)};
    }
    function describe(node,current,id,role,originals,imagePixels) {
        const img = role === 'img';
        const anchor = node.closest('a[href]');
        const candidates = [], aliases = [];
        let placeholders, densityAdjusted=false;
        const add = value => {
            const url = web(value);
            if (url && url !== current && !candidates.includes(url) && candidates.length < 16) candidates.push(url);
        };
        const identity = current && /^https?:/.test(current) && SnagImageSources.variant(current).key;
        if (identity) add(originals.get(identity));
        const linked=web(anchor?.getAttribute('href'));
        if (linked && (suffix.test(new URL(linked).pathname) || /^image\//i.test(anchor.type) ||
            anchor.matches('[data-fancybox],[data-lightbox]') || identity===SnagImageSources.variant(linked).key)) add(linked);
        if (anchor) add(anchor.getAttribute('data-pswp-src'));
        for (const attr of attributes) {
            if (['data-src','data-lazy-src'].includes(attr) && current && !(node.naturalWidth<=8 || /placeholder|spacer|transparent/i.test(current))) continue;
            add(node.getAttribute(attr));
        }
        if (img) {
            // currentSrc reveals which <picture> branch the browser actually supports, including media/type selection.
            const sets = Array.from(node.parentElement?.matches('picture') ? node.parentElement.querySelectorAll('source[srcset]') : [],s=>s.srcset);
            sets.push(node.srcset);
            const alternatives = sets.map(srcset);
            const variants = (alternatives.find(set=>set.some(v=>v.url===current)) || alternatives.at(-1)).sort((a,b)=>b.weight-a.weight);
            // A smaller srcset alternative is useful for joining captures, never as an upgrade.
            const selected = variants.find(v=>v.url===current);
            const currentRank = selected?.weight || 0;
            densityAdjusted = !!selected && (selected.descriptor.endsWith('w') || selected.weight!==1);
            for (const v of variants) {
                if (v.weight > currentRank) add(v.url);
                if (aliases.length < 32) aliases.push(v.url);
            }
            const old = previous.get(node);
            placeholders = old?.url===current ? old.placeholders : old?.placeholder ? [old.url] : [];
            if (current && (!old || old.url !== current || node.complete)) previous.set(node,{url:current,
                placeholders,placeholder:!!(node.complete && node.naturalWidth && node.naturalWidth<=8 || /placeholder|spacer|transparent/i.test(current))});
        }
        const hints = [];
        for (let el=node, depth=0; el && depth<3; depth++,el=el.parentElement)
            hints.push(el.id,el.getAttribute('class'),el.getAttribute('data-testid'));
        const bounds = node.getBoundingClientRect();
        const ui = !!node.closest('button,[role="button"]') || uiHint(hints.join(' '));
        const pixels = img && node.complete && node.naturalWidth && (densityAdjusted ? imagePixels(node,current) : node);
        return {id,kind:'image',role,current,sources:current ? [{url:current}] : [],candidates,aliases,placeholders,
            placeholder:img && previous.get(node)?.placeholder,
            ...labels(node),ui,displayEdge:Math.round(Math.max(bounds.width,bounds.height)),policy:node.referrerPolicy || '',
            loaded:img ? !!(node.complete && node.naturalWidth) : !!current,
            width:pixels && (densityAdjusted ? pixels.width : node.naturalWidth) || 0,
            height:pixels && (densityAdjusted ? pixels.height : node.naturalHeight) || 0};
    }
    async function pickedData(node,url) {
        let blob;
        if (node.localName === 'svg') {
            const copy = node.cloneNode(true);
            const defs=document.createElementNS(node.namespaceURI,'defs');
            const root=node.getRootNode(), added=new Set();
            for (const use of copy.querySelectorAll('use')) {
                const href=use.getAttribute('href') || use.getAttribute('xlink:href');
                if (!href?.startsWith('#') || href.length===1 || added.has(href) || copy.querySelector('#'+CSS.escape(href.slice(1)))) continue;
                const symbol=root.getElementById?.(href.slice(1));
                if (symbol?.namespaceURI===node.namespaceURI) { defs.append(symbol.cloneNode(true)); added.add(href); }
            }
            if (defs.childNodes.length) copy.prepend(defs);
            for (const unsafe of copy.querySelectorAll('script,foreignObject')) unsafe.remove();
            for (const el of [copy,...copy.querySelectorAll('*')]) {
                for (const a of [...el.attributes]) if (/^on/i.test(a.name) || /^(?:href|xlink:href)$/i.test(a.name) && !a.value.startsWith('#')) el.removeAttribute(a.name);
            }
            blob = new Blob([new XMLSerializer().serializeToString(copy)],{type:'image/svg+xml'});
        } else {
            if (!/^(?:data:image\/|blob:)/i.test(url)) return;
            blob = await (await fetch(url)).blob();
        }
        const type = SnagFormat.imageMime(new Uint8Array(await blob.slice(0,512).arrayBuffer())) || blob.type;
        if (!type.startsWith('image/')) return;
        if (blob.type !== type) blob=blob.slice(0,blob.size,type);
        return new Promise(resolve=>{
            const reader = new FileReader();
            reader.onload = () => resolve({url:reader.result,type:blob.type,size:blob.size});
            reader.onerror = () => resolve();
            reader.readAsDataURL(blob);
        });
    }
    return {attributes,uiHint,pixivOriginals,backgrounds,backgroundIndex,pixelSizes,labels,describe,pickedData};
})();
