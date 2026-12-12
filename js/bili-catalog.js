'use strict';

globalThis.BiliCatalog = (() => {
    const number = value => /^[1-9]\d*$/.test(String(value || '')) ? String(value) : '';
    function route(address) {
        let u;
        try { u = new URL(address); } catch { return; }
        if (!/^https?:$/.test(u.protocol)) return;
        const path = u.pathname.replace(/\/+$/,''), q = u.searchParams;
        const sid = number(q.get('sid') || q.get('business_id'));
        const type = q.get('type') || q.get('business');
        const scoped = (mid,id,kind) => {
            if (!id) return;
            const family = kind || (/series/.test(type) ? 'series' : /season|collection/.test(type) ? 'season' : 'space');
            return {kind:family,mid,id,key:family+'/'+mid+'/'+id,spacePage:true};
        };
        if (u.hostname === 'space.bilibili.com') {
            const match = /^\/(\d+)\/(favlist|lists\/(\d+)|channel\/(collectiondetail|seriesdetail))$/.exec(path);
            if (!match) return;
            if (match[2] === 'favlist') {
                const id = number(q.get('fid'));
                return {kind:'favorites',id,mid:match[1],key:'favorites/'+(id || 'user/'+match[1]),spacePage:true};
            }
            return scoped(match[1],match[3] || sid,match[4] && (match[4] === 'seriesdetail' ? 'series' : 'season'));
        }
        if (!/^(?:(?:www|m)\.)?bilibili\.com$/.test(u.hostname)) return;
        if (/^\/(?:(?:list|medialist\/play)\/watchlater(?:\/|$)|watchlater(?:\/|$))/.test(path))
            return {kind:'watchlater',key:'watchlater'};
        const fav = /^\/(?:list|medialist\/play)\/ml(\d+)(?:\/|$)/.exec(path);
        if (fav) return {kind:'favorites',id:fav[1],key:'favorites/'+fav[1]};
        const folder = /^\/(?:list|medialist\/play)\/(\d+)(?:\/|$)/.exec(path);
        if (folder) return scoped(folder[1],sid);
        const video = snagBiliRoute(address);
        if (video?.bangumi) return {kind:'pgc',...video};
        if (video && !video.list) return {kind:'video',...video,key:'video/'+video.id};
    }

    // Executed in the site's main world. Copy catalogue metadata only, never the entire page state.
    function snapshot(route,summary) {
        const state = window.__INITIAL_STATE__ || {};
        const size = d => d && {width:Number(d.width),height:Number(d.height)};
        const pages = list => (Array.isArray(list) ? list : []).map(p => ({cid:p.cid,page:p.page,part:p.part,duration:p.duration,
            dimension:size(p.dimension),first_frame:p.first_frame || p.pic || p.cover}));
        if (route.kind === 'video') {
            const v = state.videoData;
            if (!v || v.bvid !== route.id && 'av'+v.aid !== route.id.toLowerCase()) return;
            const s = v.ugc_season || state.ugc_season;
            if (!s?.sections?.length && !(v.pages?.length > 1 || v.videos > 1)) return;
            if (summary) return {key:s ? 'ugc/'+s.id : 'video/'+(v.bvid || route.id),title:s?.title || v.title,count:s?.ep_count || s?.sections?.reduce((n,g)=>n+(g.episodes?.length || 0),0) || v.pages?.length || v.videos};
            return {bvid:v.bvid,aid:v.aid,cid:v.cid,title:v.title,pic:v.pic || v.cover,pages:pages(v.pages),videos:v.videos,ugc_season:s && {
                id:s.id,title:s.title,sections:(s.sections || []).map(g => ({id:g.id,title:g.title,episodes:(g.episodes || []).map(e => ({
                    bvid:e.bvid || e.arc?.bvid,aid:e.aid || e.arc?.aid,cid:e.cid || e.page?.cid,title:e.title || e.arc?.title,
                    pic:e.pic || e.arc?.pic,cover:e.cover || e.arc?.cover,dimension:size(e.page?.dimension || e.arc?.dimension),
                    duration:e.arc?.duration || e.duration,videos:e.videos || e.arc?.videos || e.page_count || e.arc?.page_count,
                    page:e.page && {page:e.page.page,cid:e.page.cid,first_frame:e.page.first_frame},pages:pages(e.pages?.length ? e.pages : e.arc?.pages)}))}))}};
        }
        if (route.kind !== 'pgc') return;
        const queries = window.__NEXT_DATA__?.props?.pageProps?.dehydratedState?.queries || [];
        const data = queries.map(q => q.state?.data?.seasonInfo || q.state?.data).find(v => v?.episodes?.length) || {};
        const media = state.mediaInfo || data;
        const hydration = window.__PLAYURL_HYDRATE_DATA__?.result;
        const episodes = [state.epList,media.episodes,data.episodes].find(Array.isArray) || [];
        const sectionData = [state.sections,state.section,media.section,media.sections,data.section].find(Array.isArray);
        const sections = sectionData || [];
        const id = media.season_id || state.epInfo?.season_id || hydration?.supplement?.ogv_season_info?.season_id || route.seasonId;
        if (route.seasonId && id && String(id) !== route.seasonId) return;
        const known = [...episodes,...sections.flatMap(s=>s.episodes || [])];
        if (route.episodeId && known.length && !known.some(ep=>String(ep.id || ep.ep_id) === route.episodeId)) return;
        const title = media.season_title || media.title || document.querySelector('meta[property="og:title"]')?.content;
        if (summary) return {key:id ? 'pgc/'+id : route.key,title,count:episodes.length+sections.reduce((n,g)=>n+(g.episodes?.length || 0),0)};
        const clean = ep => ({id:ep.id || ep.ep_id,cid:ep.cid,bvid:ep.bvid,aid:ep.aid,title:ep.title || ep.index,cover:ep.cover || ep.pic,
            dimension:size(ep.dimension),long_title:ep.long_title || ep.longTitle || ep.index_title,duration:ep.duration,badge:ep.badge || ep.badge_info?.text,status:ep.status || ep.epStatus});
        return {season_id:id,title,episodes:episodes.map(clean),complete:!!sectionData,
            section:sections.map(s => ({id:s.id,title:s.title,episodes:(s.episodes || []).map(clean)}))};
    }
    const baseGroup = (key,title,items = []) => ({key,title,items,page:0,more:false});
    function coverURL(...values) {
        for (const value of values) {
            if (typeof value !== 'string' || !/^(?:https?:)?\/\//i.test(value)) continue;
            try {
                const url = new URL(value,'https://hdslb.com');
                if (!/(^|\.)hdslb\.com$/.test(url.hostname) || url.username || url.password || url.port) continue;
                url.protocol = 'https:';
                return url.href;
            } catch { /* Try the next cover supplied by the catalog. */ }
        }
        return '';
    }
    function archive(item) {
        const bv = item.bvid || item.bv_id;
        const bvid = /^BV[\da-z]+$/i.test(bv || '') ? bv : '';
        const aid = number(item.aid || item.id);
        const part = Number(item.page?.page) || 1;
        const invalid = !bvid && !aid || item.state < 0 || !!(Number(item.attr) & 9) ||
            item.title === '已失效视频' || item.title === '已删除视频';
        return {key:(bvid || 'av'+aid)+'/p'+part,bvid,aid,cid:number(item.cid || item.page?.cid),part,
            title:String(item.title || bvid || aid),duration:Number(item.duration) || 0,dimension:item.dimension,invalid,
            cover:coverURL(item.pic,item.cover,item.page?.first_frame),
            parts:Number(item.videos || item.page_count || (typeof item.page === 'number' && item.page) || item.pages?.length) || 0};
    }
    function parts(parent,pages,nested = true) {
        return pages.map((p,i) => {
            const part = Number(p.page) || i+1;
            const partTitle = String(p.part || 'P'+part);
            return {...parent,key:(parent.bvid || 'av'+parent.aid)+'/p'+part,part,cid:number(p.cid),parts:pages.length,expanded:true,
                parent:nested && pages.length > 1 ? parent : null,partTitle,dimension:p.dimension || parent.dimension,
                title:pages.length > 1 ? [parent.title,partTitle].join(' · ') : parent.title,duration:p.duration || parent.duration,
                cover:coverURL(p.first_frame,p.pic,p.cover) || parent.cover};
        });
    }
    function episode(ep) {
        const epId = number(ep.id || ep.ep_id);
        const label = /^\d+(?:\.\d+)?$/.test(ep.title) ? i18n('sideEpisode',String(ep.title)) : ep.title;
        return {key:'ep/'+epId,epId,cid:number(ep.cid),bvid:ep.bvid,aid:number(ep.aid),title:[label,ep.long_title].filter(Boolean).join(' · ') || epId,
            duration:Math.round((Number(ep.duration) || 0)/1000),dimension:ep.dimension,cover:coverURL(ep.cover,ep.pic),
            vip:Number(ep.status) === 13 || /会员|付费|VIP/i.test(ep.badge || ''),invalid:!epId};
    }
    const request = (path,params,spacePage = false) => mediaCommand('catalog',{request:{path,params,spacePage}});
    const view = row => request('/x/web-interface/view',row.bvid ? {bvid:row.bvid} : {aid:row.aid});
    async function loadVideo(r,v,expandedPages) {
        if ((!v?.pages?.length && !v?.ugc_season) || (v?.videos > 1 && (v.pages?.length || 0) < v.videos)) {
            const full = await view(/^av/i.test(r.id) ? {aid:r.id.slice(2)} : {bvid:r.id});
            v = {...v,...full,ugc_season:full?.ugc_season || v?.ugc_season};
        }
        const groups = [], s = v.ugc_season;
        const known = new Map(expandedPages);
        if (v.pages?.length) {
            if (v.bvid) known.set(v.bvid,v.pages);
            if (v.aid) known.set('av'+v.aid,v.pages);
        }
        if (v.pages?.length > 1) groups.push(baseGroup('parts',i18n.batchParts,parts(archive(v),v.pages,false)));
        for (const [index,section] of (s?.sections || []).entries()) {
            const rows = new Map();
            for (const ep of section.episodes || []) {
                const item = archive({...ep.arc,...ep});
                const id = item.bvid || 'av'+item.aid;
                const embedded = ep.pages?.length ? ep.pages : ep.arc?.pages;
                if (embedded?.length && embedded.length >= (known.get(id)?.length || 0)) known.set(id,embedded);
                const pages = known.get(id);
                // A CID is already playable. Opening a season must never probe its episodes.
                if (pages?.length > 1) {
                    for (const row of parts(item,pages)) rows.set(row.key,row);
                } else {
                    const page = pages?.find(p=>Number(p.page || 1) === item.part) || ep.page;
                    if (!item.cid) item.cid = number(page?.cid);
                    item.cover = coverURL(page?.first_frame,page?.pic,page?.cover) || item.cover;
                    rows.set(item.key,item);
                }
            }
            groups.push(baseGroup('section/'+(section.id || index),section.title || s.title,[...rows.values()]));
        }
        return {key:s ? 'ugc/'+s.id : 'video/'+(v.bvid || r.id),title:s?.title || v.title,groups};
    }
    function pgcCatalog(v,r) {
        const groups = [baseGroup('main',i18n.batchMain,(v.episodes || []).map(episode))];
        for (const [i,s] of (v.section || []).entries())
            groups.push(baseGroup('section/'+(s.id || i),s.title || i18n.batchExtras,(s.episodes || []).map(episode)));
        return {key:'pgc/'+(v.season_id || r.seasonId || r.episodeId),title:v.season_title || v.title || i18n.batchPgc,groups:groups.filter(g => g.items.length)};
    }
    const names = {watchlater:'batchWatchlater',favorites:'batchFavorites',season:'batchSeason',series:'batchSeries',space:'batchSeason',pgc:'batchPgc',video:'batchParts'};
    async function next(group,r,expandedPages) {
        const page = group.page+1, size = 20;
        let data, rows, total, more;
        if (r.kind === 'watchlater') {
            data = await request('/x/v2/history/toview',{});
            rows = data?.list || []; more = false;
        } else if (r.kind === 'favorites') {
            data = await request('/x/v3/fav/resource/list',{media_id:group.folder || r.id,pn:page,ps:size},r.spacePage);
            rows = data?.medias || []; total = data?.info?.media_count;
            group.title = data?.info?.title || group.title;
            more = data?.has_more;
        } else {
            let family = group.family || r.kind;
            if (family !== 'series') {
                try {
                    data = await request('/x/polymer/web-space/seasons_archives_list',{mid:r.mid,season_id:r.id,page_num:page,page_size:size},true);
                } catch (error) {
                    if (family !== 'space' || error.message !== i18n.batchUnavailable) throw error;
                }
                if (family === 'space') {
                    const owner = number(data?.meta?.mid);
                    family = (!owner || owner === r.mid) && (data?.meta || data?.archives?.length) ? 'season' : 'series';
                }
            }
            if (family === 'series') {
                data = await request('/x/series/archives',{mid:r.mid,series_id:r.id,pn:page,ps:size,only_normal:true,sort:'asc'},true);
                if (!group.page && !data?.meta?.name) {
                    try { group.title = (await request('/x/series/series',{series_id:r.id},true))?.meta?.name || group.title; }
                    catch (error) { if (error.message === i18n.batchRateLimit) throw error; }
                }
            }
            group.family = family;
            group.title = data?.meta?.name || group.title;
            rows = data?.archives || []; total = data?.page?.total ?? data?.meta?.total;
        }
        const seen = new Set(group.items.map(row => row.key));
        const fresh = rows.map((item,index) => {
            const row = archive(item);
            if (!row.bvid && !row.aid) row.key = group.key+'/missing/'+page+'/'+index;
            if (r.kind === 'favorites' && item.type != null && Number(item.type) !== 2) {
                row.unsupported = true; row.invalid = true;
            }
            if (Array.isArray(item.pages) && item.pages.length > 1 && item.pages.length >= row.parts)
                expandedPages?.set(row.bvid || 'av'+row.aid,item.pages);
            return row;
        }).filter(row => !seen.has(row.key) && seen.add(row.key));
        group.items.push(...fresh); group.page = page; group.total = Number(total) || 0;
        group.more = !!fresh.length && (more != null ? !!more : total != null ? page*size < total : rows.length === size);
        return group;
    }
    async function load(r,pageData,expandedPages) {
        if (r.kind === 'video') return loadVideo(r,pageData,expandedPages);
        if (r.kind === 'pgc') {
            let v = pageData;
            if (!v?.episodes?.length || v.complete === false) {
                try { v = await request('/pgc/view/web/season',r.episodeId ? {ep_id:r.episodeId} : {season_id:r.seasonId}); }
                catch (error) { if (!v?.episodes?.length) throw error; }
            }
            return pgcCatalog(v,r);
        }
        let groups = [baseGroup(r.key,i18n[names[r.kind]])];
        if (r.kind === 'favorites' && !r.id) {
            const list = await request('/x/v3/fav/folder/created/list-all',{up_mid:r.mid},true);
            groups = (list?.list || []).map(f => ({...baseGroup('ml'+f.id,f.title),folder:f.id,more:true,total:f.media_count}));
        }
        if (groups.length) await next(groups[0],r,expandedPages);
        return {key:r.key,title:groups.length === 1 ? groups[0].title : i18n[names[r.kind]],groups};
    }
    async function expand(row,expandedPages) {
        const id = row.bvid || 'av'+row.aid;
        let pages = expandedPages?.get(id);
        if (!pages || row.parts > 1 && pages.length !== row.parts) {
            const v = await view(row);
            pages = (v.pages?.length ? v.pages : [{cid:v.cid,duration:v.duration}]).map(p=>({...p,cover:p.cover || v.pic || v.cover}));
            expandedPages?.set(id,pages);
        }
        return parts(row,pages);
    }
    return {route,snapshot,load,next,expand,names};
})();
