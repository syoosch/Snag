'use strict';

const assert = require('node:assert/strict');
const {until,intercept} = require('./harness');
const call = (session,fn,...args) => session.eval('('+fn.toString()+')(...'+JSON.stringify(args)+')');
const click = (s,id) => call(s,id=>document.getElementById(id).click(),id);
const input = (s,id,value,event='input') => call(s,(id,v,event)=>{
    const n = document.getElementById(id); n.value = v; n.dispatchEvent(new Event(event,{bubbles:true}));
},id,value,event);
const check = async (s,expression,why) => assert.ok(await until(()=>s.eval(expression),12000),why || expression);
async function checkAllHistory(session,expression) {
    assert.ok(await until(async () => {
        if (!await session.eval('!$id("downloads-panel").hidden && !$id("downloads-scroll").hidden')) return false;
        if (await session.eval('$id("downloads-more").getClientRects().length > 0')) {
            await click(session,'downloads-more');
            return false;
        }
        if (await session.eval('!$id("downloads-tail").hidden')) {
            await session.eval('$id("downloads-scroll").scrollTop=$id("downloads-scroll").scrollHeight');
            return false;
        }
        return session.eval(expression);
    },12000),expression);
}
async function checkContrast(panel,selectors) {
    for (const theme of ['light','dark']) {
        await panel.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
        const ratios = await call(panel,async selectors=>{
            await new Promise(requestAnimationFrame);
            const transitions = selectors.flatMap(s=>document.querySelector(s)?.getAnimations() || []).filter(a=>a instanceof CSSTransition);
            await Promise.all(transitions.map(a=>a.finished.catch(()=>{})));
            function luminance(color) {
                const [r,g,b] = color.match(/[\d.]+/g).slice(0,3).map(value=>{
                    const c = Number(value)/255;
                    return c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4;
                });
                return 0.2126*r+0.7152*g+0.0722*b;
            }
            return selectors.map(selector=>{
                const node = document.querySelector(selector);
                if (!node?.getClientRects().length) return 0;
                const style = getComputedStyle(node), fg = luminance(style.color), bg = luminance(style.backgroundColor);
                return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
            });
        },selectors);
        ratios.forEach((ratio,i)=>assert.ok(ratio >= 4.5,theme+' '+selectors[i]+' contrast '+ratio.toFixed(2)));
    }
    await panel.send('Emulation.setEmulatedMedia',{features:[]});
}
const json = data => ['application/json',JSON.stringify(data)];
async function host(browser,reply) {
    await browser.sw.eval('chrome.offscreen.createDocument({url:"media-host.html",reasons:["BLOBS"],justification:"Local batch fixtures"})');
    const target = await until(async()=>(await browser.targets()).find(t=>t.url === browser.url('media-host.html')));
    const session = await browser.attach(target.targetId);
    await session.eval('initialized.then(()=>true)');
    if (reply) await intercept(session,['https://*/*'],reply);
    await session.eval('BiliBatches.cooldown=()=>0');
    return session;
}
async function panel(browser,tab,reply,width=320) {
    const p = await browser.open('about:blank',width,720);
    await intercept(p,['https://*/*'],reply || (()=>json({code:-404})));
    await p.send('Page.navigate',{url:browser.url('sidebar.html?tabId='+tab)});
    await check(p,'typeof BiliWorkbench!=="undefined" && !loading && !!tabId');
    return p;
}
module.exports = {call,click,input,check,checkAllHistory,checkContrast,json,host,panel};
