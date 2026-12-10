'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launch, serve, html, send, test, until} = require('./lib/harness');
const {call, click, input, panel, check} = require('./lib/bili-batch');
const {png} = require('./lib/images');

async function press(page, key, code, keyCode) {
    const params = {key, code, windowsVirtualKeyCode:keyCode};
    const text = key === ' ' ? ' ' : key === 'Enter' ? '\r' : '';
    await page.send('Input.dispatchKeyEvent', {...params,type:text ? 'keyDown' : 'rawKeyDown',text});
    await page.send('Input.dispatchKeyEvent', {...params,type:'keyUp'});
}

async function clickCard(page, title, selector) {
    const point = await until(() => call(page, async (title, selector) => {
        const card = Array.from(document.querySelectorAll('.resource')).find(n => n.querySelector('h3').textContent === title);
        const item = card?.querySelector(selector);
        if (!item) return;
        item.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(requestAnimationFrame);
        const rect = item.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        if (rect.width && rect.height && item.contains(document.elementFromPoint(x,y))) return [x,y];
    }, title, selector));
    assert.ok(point, title+' '+selector+' has a visible click target');
    await page.click(...point);
}

test('连续看图、原图回退和跨筛选批量保存', async t => {
    const files = new Map();
    const markup = [];
    for (let index=1; index<=47; index++) {
        files.set('/photo-'+index+'.png',png(340+index,240,index));
        const original = index===1 ? ' data-original="/original.png"' : index===2 ? ' data-original="/unavailable.png"' : '';
        markup.push('<img alt="Photo '+index+'" src="/photo-'+index+'.png"'+original+'>');
    }
    const gif = Buffer.from('47494638396178005a00800000000000ffffff21f90400080000002c000000000100010000020244010021f90400080000002c00000000010001000002024c01003b','hex');
    files.set('/motion.gif', gif);
    for (const [index, size] of [20,22].entries()) {
        files.set('/tiny-'+index+'.png',png(size,size));
        markup.push('<img alt="Tiny '+index+'" src="/tiny-'+index+'.png">');
    }
    markup.push('<img alt="Motion" src="/motion.gif">');
    let releaseOriginal;
    const site = await serve((req,res,url) => {
        if (url.pathname==='/gallery') return html(res,'<title>Photo walk</title><article>'+markup.join('')+'</article>');
        if (url.pathname==='/empty') return html(res,'<title>Next page</title>');
        if (url.pathname==='/original.png') {
            releaseOriginal = () => { if (!res.destroyed) send(req,res,png(900,700),'image/png',
                {'Content-Disposition':'inline; filename="print-master.png"'}); };
            return true;
        }
        if (url.pathname==='/unavailable.png') { res.writeHead(404); res.end(); return true; }
        const bytes = files.get(url.pathname);
        if (bytes) { send(req,res,bytes,url.pathname.endsWith('.gif') ? 'image/gif' : 'image/png'); return true; }
    });
    t.defer(site.close);
    const browser = await launch({offline:true}); t.defer(browser.close);
    const source = await browser.open(site.origin+'/gallery');
    await check(source,'document.images.length===50 && [...document.images].every(n=>n.complete && n.naturalWidth)');
    const p = await panel(browser,await browser.tabId('/gallery'),undefined,300);
    await p.eval('document.querySelector("[data-filter=image]").click()');
    await check(p,'$id("cards").children.length===45 && document.querySelector("[data-filter=image] .filter-count").textContent==="48"');
    const right = () => press(p,'ArrowRight','ArrowRight',39);
    const left = () => press(p,'ArrowLeft','ArrowLeft',37);
    const space = () => press(p,' ','Space',32);
    const escape = () => press(p,'Escape','Escape',27);
    const format = value => input(p,'image-format',value,'change');
    async function position(current,total) {
        await check(p,'$id("image-viewer").open && JSON.stringify($id("viewer-position").textContent.match(/\\d+/g)?.map(Number))==="'+JSON.stringify([current,total])+'"');
    }
    const width = w => check(p,'$id("viewer-image").naturalWidth==='+w);
    const selected = count => check(p,'!$id("batch").hidden && $id("save-selected").textContent.includes("('+count+')")');

    await clickCard(p,'photo-1.png','.thumb');
    await position(1,48); await width(341);
    assert.equal(await p.eval('$id("viewer-title").textContent'),'photo-1.png');
    assert.ok(await p.eval('$id("viewer-prev").disabled'));
    await left(); await position(1,48);
    assert.equal(releaseOriginal,undefined,'opening viewer only reads the captured rendition');
    await click(p,'viewer-original');
    assert.ok(await until(() => !!releaseOriginal),'original request started');
    await right(); await position(2,48); await width(342);
    releaseOriginal();
    await click(p,'viewer-original');
    await check(p,'$id("image-viewer").textContent.includes(i18n.imageUsedCapture)');
    await width(342);
    assert.equal(await p.eval('$id("viewer-title").textContent'),'photo-2.png');
    await space(); await selected(1);
    assert.ok(await p.eval('$id("viewer-select").checked'));
    await p.eval('$id("viewer-select").focus()'); await space(); await selected(0);
    assert.ok(!await p.eval('$id("viewer-select").checked'),'space on the native checkbox toggles exactly once');
    await space(); await escape();
    await check(p,'!$id("image-viewer").open && document.activeElement.matches(".thumb") && document.activeElement.closest(".resource").querySelector("h3").textContent==="photo-2.png"');
    t.check('首张不能再往前翻，切图丢弃迟到的原图，原图失效可继续看抓取版，空格只切换一次',true);

    await clickCard(p,'photo-45.png','.thumb');
    await selected(2);
    assert.ok(!await p.eval('$id("image-viewer").open'),'ordinary thumbnail remains a selection toggle in multi-select');
    // Open several rows earlier so returning to Photo 46 actually requires scrolling the grid.
    await clickCard(p,'photo-35.png','.image-open-viewer');
    for (let index=35; index<45; index++) await right();
    await position(45,48); await right(); await position(46,48); await width(386);
    await escape();
    await check(p,'document.activeElement.matches(".thumb") && document.activeElement.closest(".resource").querySelector("h3").textContent==="photo-46.png"');
    const restored = await call(p,() => {
        const thumb = document.activeElement;
        const rect = thumb.getBoundingClientRect();
        const footer = document.getElementById('batch').getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width/2,rect.y + rect.height/2);
        return {top:rect.top,bottom:rect.bottom,footerTop:footer.top,hitThumb:thumb.contains(hit)};
    });
    assert.ok(restored.top >= 0 && restored.bottom <= restored.footerTop && restored.hitThumb,
        'Restored thumbnail must be fully visible above the selection bar and clickable at its center: '+JSON.stringify(restored));
    await clickCard(p,'photo-46.png','.toggle-details');
    assert.ok(await p.eval('!!document.querySelector(".resource .details:not([hidden]) .image-preview") && !$id("image-viewer").open'));
    await clickCard(p,'photo-46.png','.toggle-details');
    await clickCard(p,'motion.gif','.image-open-viewer');
    await position(48,48); assert.ok(await p.eval('$id("viewer-next").disabled'));
    await right(); await position(48,48); await escape();
    t.check('跨过首批 45 张仍可浏览，退出后回到最后查看的缩略图，多选保留独立的详情入口',true);

    await format('PNG'); await input(p,'image-sort','pixels','change');
    await clickCard(p,'photo-47.png','.image-open-viewer');
    await position(1,47);
    await p.eval('$id("viewer-next").focus()'); await press(p,'Enter','Enter',13);
    await position(2,47); await width(386); await click(p,'viewer-close');
    await p.eval('$id("small-images").querySelector("summary").click()');
    await clickCard(p,'tiny-1.png','.image-open-viewer');
    await position(1,2); await right(); await position(2,2); await width(20); await escape();
    assert.ok(await p.eval('document.activeElement.closest("#small-image-cards")!==null'));
    await p.eval('$id("small-images").querySelector("summary").click()');
    t.check('浏览顺序遵从格式筛选和像素排序，展开的小图在独立范围内翻页',true);

    await format('GIF'); await selected(2);
    assert.equal(await p.eval('$id("image-selection-count").textContent'),await p.eval('i18n("imageSelectionHidden",["2","2"])'));
    await clickCard(p,'motion.gif','.image-open-viewer'); await position(1,1);
    assert.ok(await p.eval('$id("viewer-next").disabled && $id("viewer-prev").disabled'));
    await escape();
    await click(p,'select-all'); await selected(3);
    await click(p,'select-all'); await selected(2);
    await click(p,'select-all'); await selected(3);
    await format('JPG'); await check(p,'!$id("empty").hidden && !$id("save-selected").disabled && !$id("copy-selected").disabled');
    await selected(3);
    assert.ok(await p.eval('!$id("image-selection-count").hidden && $id("image-selection-count").textContent.includes("3")'));
    await p.eval('Object.defineProperty(navigator.clipboard,"writeText",{value:async text=>{window.copiedSelection=text}})');
    await click(p,'copy-selected');
    const expected = ['/photo-2.png','/photo-45.png','/motion.gif'];
    await check(p,'typeof copiedSelection==="string"');
    assert.deepEqual((await p.eval('copiedSelection')).trim().split(/\r?\n/).map(url=>new URL(url).pathname).sort(),[...expected].sort());
    await format(''); await input(p,'image-min','640','change');
    await check(p,'!$id("empty").hidden && !$id("save-selected").disabled');
    await selected(3);
    await click(p,'save-selected');
    const saved = await until(() => {
        const names=browser.files().filter(name=>!name.endsWith('.crdownload') && !name.endsWith('.tmp'));
        return names.length===3 && names.map(name=>fs.readFileSync(path.join(browser.downloads,name)));
    },16000);
    assert.ok(saved,'all three selected files saved while the current filter is empty');
    for (const file of expected) assert.ok(saved.some(bytes=>bytes.equals(files.get(file))),file);
    t.check('当前筛选的全选和取消保留其他选择，零匹配时复制和实际保存的仍是全部已勾文件',true);

    await input(p,'image-min','0','change'); await input(p,'image-sort','page','change');
    const multi = await p.eval('$id("multi").getAttribute("aria-pressed")==="true"');
    await clickCard(p,'photo-1.png',multi ? '.image-open-viewer' : '.thumb'); await position(1,48);
    const previousOriginal = releaseOriginal;
    await click(p,'viewer-original');
    assert.ok(await until(() => releaseOriginal !== previousOriginal));
    releaseOriginal();
    await width(900);
    await check(p,'$id("viewer-title").textContent==="print-master.png"');
    t.check('大图查看器使用实际原图响应指定的文件名，原图请求失败时保留抓取版的文件名',true);
    await source.eval('(()=>{const image=new Image();image.alt="New photo";image.src="/photo-4.png?new=1";document.querySelector("article").prepend(image)})()');
    await check(p,'document.querySelector("[data-filter=image] .filter-count").textContent==="49"');
    await right(); await position(2,48); await width(342);
    await source.send('Page.navigate',{url:site.origin+'/empty'});
    await check(p,'!$id("image-viewer").open');
    t.check('浏览时网页新增图片仍按打开时的顺序翻页，原网页导航后关闭旧图',true);
    assert.deepEqual(p.errors,[]);
});
