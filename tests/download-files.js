'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {launch,test,until} = require('./lib/harness');
const {call,host,panel} = require('./lib/bili-batch');

test('浏览器成品的存在状态、文件操作与历史恢复',async t => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(),'snag-existing-files-'));
    t.defer(() => {
        const dir = fs.realpathSync(profile);
        if (path.dirname(dir) === fs.realpathSync(os.tmpdir()) && path.basename(dir).startsWith('snag-existing-files-'))
            fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250});
    });
    let b = await launch({offline:true,profile});
    t.defer(() => b.close());
    const p = await panel(b,await b.tabId('about:blank'));
    const media = await host(b);
    const names = ['browser','media','image','episode','keep','delete','show-moved'];
    const ids = {};
    const filename = name => path.join(b.downloads,name+'.txt');
    for (const name of names) {
        ids[name] = await call(b.sw,name => chrome.downloads.download({
            url:'data:text/plain,'+name,filename:name+'.txt',saveAs:false
        }),name);
        assert.ok(await until(() => fs.existsSync(filename(name))));
        await call(p,fileId=>chrome.runtime.sendMessage({downloadHistory:'associate',fileId}),ids[name]);
    }
    const list = (refreshFiles = false) => call(p,refreshFiles =>
        chrome.runtime.sendMessage({downloadHistory:'list',refreshFiles}),refreshFiles);
    assert.ok(await until(async() => (await list()).filter(r=>r.state === 'done').length === names.length),JSON.stringify(await list()));
    const leaf = name => ({id:name,state:'done',title:name,filename:name+'.txt',fileId:ids[name]});
    const jobs = [leaf('media'),{...leaf('image'),imageBatch:'album',batchTitle:'Album'},
        {id:'series',batch:true,state:'done',title:'Series',rows:[{...leaf('episode'),key:'part-1'}]},
        {id:'custom',state:'done',title:'Local',filename:'local.txt',destination:{folder:'Chosen',path:'Tests'}}];
    const snapshot = revision => call(media,(jobs,revision) =>
        chrome.runtime.sendMessage({mediaTarget:'sidebar',instance:'file-test',revision,jobs}),jobs,revision);
    await snapshot(1);
    const byId = async (refresh = false) => {
        const records = await list(refresh);
        return new Map(records.flatMap(group=>group.rows || [group]).map(file=>[file.fileId,file]));
    };
    const initial = await byId(true);
    for (const [name,id] of Object.entries(ids)) {
        assert.equal(initial.get(id).exists,true);
        assert.equal(initial.get(id).filename,filename(name));
    }
    assert.equal(initial.get(undefined).id,'custom');
    assert.equal(initial.get(undefined).exists,undefined);
    t.check('原生、媒体、图片与选集子项获取浏览器完整路径，自选目录保留原信息',true);

    const keep = initial.get(ids.keep);
    const refused = await call(p,async file => {
        const original = chrome.downloads.open;
        let invoking = true, synchronous;
        chrome.downloads.open = () => {synchronous = invoking; throw new Error('User gesture required');};
        try {
            const action = SnagDownloadFiles.perform('open',file);
            invoking = false;
            try {await action;} catch (error) {return [synchronous,error.message];}
        } finally {chrome.downloads.open = original;}
    },keep);
    assert.deepEqual(refused,[true,'downloadPanelFileActionFailed']);
    assert.equal((await byId()).get(ids.keep).exists,true);
    // Simulate Chromium learning about the missing file in open(), before
    // search() or the background change event has caught up.
    fs.renameSync(filename('media'),filename('media-moved'));
    await call(p,async file => {
        const original = chrome.downloads.open;
        chrome.downloads.open = async () => {throw new Error('Download file already deleted');};
        try {await SnagDownloadFiles.perform('open',file);} finally {chrome.downloads.open = original;}
    },initial.get(ids.media));
    assert.equal((await byId(true)).get(ids.media).exists,false);
    await snapshot(2);
    assert.equal((await byId()).get(ids.media).exists,false);
    t.check('打开使用原点击手势，拒绝打开保留可用态，点击发现缺失后快照不会恢复旧状态',true);

    // An erased child may still be shown by another sidebar until its next
    // render. Neither a stale button nor a clear operation should open its folder.
    await call(b.sw,id=>chrome.downloads.erase({id}),ids.episode);
    const shown = await call(p,async file => {
        const original = chrome.downloads.show;
        let calls = 0;
        chrome.downloads.show = () => {calls++;};
        try {await SnagDownloadFiles.perform('show',file);return calls;}
        finally {chrome.downloads.show = original;}
    },initial.get(ids.episode));
    assert.equal(shown,0);
    assert.equal((await byId()).get(ids.episode).exists,false);
    assert.ok(fs.existsSync(filename('episode')));

    await call(p,file => SnagDownloadFiles.perform('delete',file),initial.get(ids.delete));
    assert.ok(!fs.existsSync(filename('delete')));
    assert.equal((await byId()).get(ids.delete).exists,false);
    assert.deepEqual(await call(b.sw,id=>chrome.downloads.search({id}).then(items=>items.map(i=>i.id)),ids.delete),[ids.delete]);
    t.check('抹除子项的原生记录后定位无副作用，删除临时成品只删除文件并立即更新历史',true);

    // Track an open-panel scan and its delayed follow-up, including IDs queued
    // by earlier scans that have since become missing.
    await b.sw.eval(`globalThis.fileQueries=[];
        const nativeSearch=chrome.downloads.search.bind(chrome.downloads);
        chrome.downloads.search=(query,...args)=>{fileQueries.push(query.id);return nativeSearch(query,...args)};`);
    await byId(true);
    assert.ok((await b.sw.eval('fileQueries')).includes(ids.keep));
    fs.renameSync(filename('show-moved'),filename('new-location'));
    await call(p,async file => {
        const original = chrome.downloads.show;
        chrome.downloads.show = () => {}; // The platform has no result callback for locating a file.
        try {await SnagDownloadFiles.perform('show',file);}
        finally {chrome.downloads.show = original;}
    },initial.get(ids['show-moved']));
    // These ordinary list reads do not rescan previously confirmed files.
    assert.ok(await until(async() => (await byId()).get(ids['show-moved']).exists === false,20000));
    t.check('定位调用静默返回时仍能在浏览器磁盘扫描后发现移动的文件',true);
    assert.ok(await until(async()=>(await b.sw.eval('fileQueries')).filter(id=>id===ids.keep).length>=2,20000),'delayed disk check ran');
    const searched = await b.sw.eval('fileQueries');
    assert.ok(!searched.includes(ids.media) && !searched.includes(ids.episode),'skip already missing single and batch files in both scans');
    t.check('重新打开面板及延迟复查都跳过已确认缺失的文件和批次子项',true);

    // Move files with the browser closed. Read the worker's journal directly
    // on restart, without opening a sidebar or sending a list request.
    await b.close();
    fs.renameSync(filename('image'),filename('image-moved'));
    fs.renameSync(filename('browser'),filename('browser-renamed'));
    b = await launch({offline:true,profile});
    const restored = async () => b.sw.eval(`new Promise((resolve,reject)=>{
        const open = indexedDB.open("snag-download-history");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result, read = db.transaction("entries").objectStore("entries").getAll();
            read.onsuccess = () => {db.close();resolve(read.result.flatMap(row=>row.rows || [row]));};
            read.onerror = () => {db.close();reject(read.error);};
        };
    })`);
    assert.ok(await until(async () => {
        const rows = await restored();
        return ['media','image','browser','episode','delete'].every(name=>rows.find(r=>r.fileId===ids[name])?.exists===false)
            && rows.find(r=>r.fileId===ids.keep)?.exists === true && rows.find(r=>r.id==='custom')?.exists == null;
    },20000),'recovered journal '+JSON.stringify((await restored()).map(r=>[r.id || r.key,r.fileId,r.state,r.exists])));
    t.check('浏览器关闭时移动图片与改名原生文件，恢复后台时两种记录都转为缺失',true);
});
