'use strict';

const assert = require('node:assert/strict');
const {fixture,launch,serve,send,html,until,test} = require('./lib/harness');

test('封面预览与不可见串流的占位卡',async t => {
    const movie = fixture('video.mp4');
    const site = await serve((req,res,url) => {
        if (url.pathname === '/film.mp4') { send(req,res,movie,'video/mp4'); return true; }
        return html(res,'<style>video{display:block;width:120px;height:80px}#shell{transition:opacity .5s}#shell.fade{opacity:0}'+
            '#shell.hover-only:not(:hover) video{opacity:0}</style>'+
            '<a id="card" href="/watch/cover"><video title="Cover" muted loop></video></a>'+
            '<section id="shell"><video id="film" title="Feature" muted loop></video></section>'+
            '<script>const data=Uint8Array.from(atob("'+movie.toString('base64')+'"),x=>x.charCodeAt(0));'+
            'const stream=()=>URL.createObjectURL(new Blob([data],{type:"video/mp4"}));'+
            'film.src=stream();film.play();const cover=card.querySelector("video");'+
            'card.onpointerenter=()=>{if(!cover.src)cover.src=stream();cover.play()};card.onpointerleave=()=>cover.pause();</script>');
    });
    t.defer(site.close);
    const browser=await launch();
    t.defer(browser.close);
    const page=await browser.open(site.origin+'/feed'), tab=await browser.tabId('/feed');
    const panel=await browser.open(browser.url('sidebar.html?tabId='+tab));
    const wait=async(expr,note)=>assert.ok(await until(()=>panel.eval(expr)),note);
    const byTitle=title=>'groups.find(g=>g.point?.title==='+JSON.stringify(title)+')';
    const cover=byTitle('Cover'), feature=byTitle('Feature');
    const coverItem='frames.get(0)?.items.find(i=>i.title==="Cover")';
    const counts='["all","video"].map(k=>+filterButtons.get(k).lastElementChild.textContent)';
    await wait(feature+'?.playerOnly','muted feature without native controls is visible');
    const hover = (x,y)=>page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    await hover(36,35);
    await wait(coverItem+'?.playing','hover started actual cover playback');
    assert.ok(!await panel.eval(cover));
    assert.deepEqual(await panel.eval(counts),[1,1]);
    await hover(220,210);
    await wait(coverItem+'?.playing===false','leaving pauses cover in place');
    assert.ok(!await panel.eval(cover));
    t.check('静音跳转封面在播放及移开后暂停时均未计数，正常静音正片仍显示',true);

    await panel.eval('$id("pick").click()');
    await wait('picking','picker ready');
    await page.click(36,35);
    await wait('picked?.title==="Cover" && '+cover+'?.playerOnly','explicit pick reveals the player');
    await panel.eval('$id("back").click()');
    await wait('!picked && !'+cover,'ordinary list hides it again');
    assert.equal(await page.eval('location.pathname'),'/feed');
    t.check('手动点选仍可查看和定位封面元素，返回列表后恢复自动过滤',true);

    await page.eval('history.replaceState(null,"","#/feed")');
    for (const destination of ['#/watch/42','#!/watch/42']) {
        await page.eval('card.href="#chapter"');
        await wait(cover+'?.playerOnly','in-page chapter anchor retains the paused player');
        await page.eval('card.href='+JSON.stringify(destination));
        await wait('!'+cover,'hash navigation card hides the preview');
    }
    t.check('SPA 的两种 hash 路由跳转可识别，页内章节链接保留播放器',true);

    await page.eval('shell.classList.add("fade")');
    await wait('!'+feature,'opacity transition reaching zero hides the feature');
    assert.equal(await page.eval('film.paused'),false);
    await page.eval('shell.classList.remove("fade")');
    await wait(feature+'?.playerOnly','showing the ancestor restores the player');
    await page.eval('film.pause(); shell.style.visibility="hidden"');
    await wait('!'+feature,'visibility:hidden on a paused player ancestor');
    await page.eval('shell.style.visibility="visible"');
    await wait(feature+'?.playerOnly','visible paused player restored');
    t.check('祖先的透明度过渡和可见性变化会即时移除或恢复占位卡',true);

    await page.eval('shell.classList.add("hover-only")');
    await wait('!'+feature,'CSS hover rule hides the paused player');
    const {x,y}=await page.eval('film.getBoundingClientRect().toJSON()');
    await hover(x+10,y+10);
    await wait(feature+'?.playerOnly','CSS hover alone restores the paused player');
    await hover(220,210);
    await wait('!'+feature,'CSS hover exit alone hides the paused player');
    await page.eval('shell.classList.remove("hover-only")');
    await wait(feature+'?.playerOnly','normal display restored');
    t.check('纯 CSS 悬停显隐在播放器暂停且无过渡时双向更新',true);

    await page.eval(`(async()=>{
        const access = await navigator.requestMediaKeySystemAccess('org.w3.clearkey',
            [{videoCapabilities:[{contentType:'video/webm; codecs="vp8"'}]}]);
        const protectedVideo = document.createElement('video');
        protectedVideo.id='protected-video';
        protectedVideo.title='Protected';
        protectedVideo.muted=true;
        await protectedVideo.setMediaKeys(await access.createMediaKeys());
        card.append(protectedVideo);
        protectedVideo.src=stream();
    })()`);
    const protectedGroup=byTitle('Protected');
    await wait(protectedGroup+'?.playerOnly && '+protectedGroup+'?.point.protectedMedia','native MediaKeys player stays discoverable');
    await page.eval('document.getElementById("protected-video").remove()');
    await wait('!'+protectedGroup,'removed protected player left the list');
    t.check('已关联原生 MediaKeys 的静音播放器保留受保护占位卡',true);

    await page.eval('cover.src="/film.mp4";cover.play()');
    await wait(cover+'?.tracks.some(t=>t.record.url.endsWith("/film.mp4"))','real downloadable cover file retained');
    assert.deepEqual(await panel.eval(counts),[2,2]);
    t.check('有真实文件的封面进入正常下载列表并计数',true);
    assert.deepEqual(panel.errors,[]);
});
