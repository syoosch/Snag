'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
require('../js/bili-subtitles');

const {list,read} = BiliSubtitles;
test('片段字幕按实际关键帧起点平移，保留两端相交的对白',()=>{
    const cues = [[0,58000],[57000,59000],[61500,62000],[89000,93000],[90000,92000]]
        .map(([start,end],i)=>({start,end,text:'line '+i}));
    assert.equal(BiliSubtitles.render(cues,32,58),'\uFEFF1\r\n00:00:00,000 --> 00:00:01,000\r\nline 1\r\n\r\n'+
        '2\r\n00:00:03,500 --> 00:00:04,000\r\nline 2\r\n\r\n3\r\n00:00:31,000 --> 00:00:32,000\r\nline 3\r\n\r\n');
    assert.throws(()=>BiliSubtitles.render(cues,2,64),/mediaClipNoSubtitles/);
});
const source = {cid:'12345',aid:67890,bvid:'BV1Subtitle'};
const chinese = {id:13643112644608000,id_str:'13643112644608002',lan:'zh-Hans',lan_doc:'中文（简体）',
    subtitle_url:'//i0.hdslb.com/bfs/subtitle/a.json?auth_key=private',type:0};
const auto = {id_str:'1321703999140912128',lan:'ai-zh',lan_doc:'中文',ai_type:0,type:1,
    subtitle_url:'http://aisubtitle.hdslb.com/bfs/ai_subtitle/prod/6789012345abcd?auth_key=hidden'};
const english = {id:77,lan:'en-US',lan_doc:'英语（美国）',subtitle_url:'//subtitle.bilibili.com/bfs/subtitle/en.json'};
const player = (...entries) => ({cid:12345,aid:67890,bvid:source.bvid,subtitle:{subtitles:entries}});
const body = content=>({body:[{from:0,to:1.2,content}]});
const select = (...ids) => ({...source,ids});
function mock(data,...responses) {
    const players = [], files = [];
    globalThis.BiliAPI = {async player(params,signal) {
        players.push(params);
        if (typeof data === 'function') return data(signal);
        return data;
    }};
    globalThis.fetchPart = async (file,part,signal) => {
        files.push({file,part,signal});
        const value = responses.shift();
        if (typeof value === 'function') return value(signal);
        if (typeof value === 'number') throw Object.assign(new Error('mediaSourceFailed'),{sourceFailure:{status:value}});
        return value instanceof Response ? value : Response.json(value);
    };
    return {players,files};
}

test('列表仅传安全字段，保留 64 位编号与多条同语言字幕，按选择次序获取正文',async()=>{
    const another = {...chinese,id_str:'92',subtitle_url:'//aisubtitle.hdslb.com/bfs/subtitle/b.json'};
    const {players,files} = mock(player(chinese,auto,another,english,chinese),body('自动'),body('Hello'),body('人工'));
    const items = await list(source);
    assert.deepEqual(players,[{cid:'12345',aid:'67890'}]);
    assert.deepEqual(items.map(item=>item.id),[chinese.id_str,auto.id_str,'92','77']);
    assert.deepEqual(items[0],{id:chinese.id_str,lang:'zh-Hans',title:'中文（简体）'});
    assert.match(items[1].title,/AI/);
    assert.doesNotMatch(JSON.stringify(items),/auth_key|https|hdslb/);
    assert.equal(files.length,0);
    const ids = [auto.id_str,'77',chinese.id_str];
    const subtitles = await read(select(...ids));
    assert.equal(players.length,1);
    assert.deepEqual(subtitles.map(s=>s.id),ids);
    assert.deepEqual(subtitles.map(s=>s.language),['chi','eng','chi']);
    assert.deepEqual(subtitles.map(s=>s.text.split('\r\n')[2]),['自动','Hello','人工']);
    assert.doesNotMatch(JSON.stringify(subtitles),/auth_key|hdslb/);
    assert.deepEqual(files.map(({part})=>part.url),[auto.subtitle_url.replace('http:','https:'),'https:'+english.subtitle_url,'https:'+chinese.subtitle_url]);
    for (const {file,part,signal} of files) {
        assert.equal(file.url,part.url);
        assert.equal(file.subtitle,true);
        assert.equal(file.headers.referer,'https://www.bilibili.com/');
        assert.ok(signal instanceof AbortSignal);
    }
});

test('使用 BV 和剧集 ID，SRT 支持跨小时进位、双语行、表情和零起点',async()=>{
    const subtitle = {...auto,lan:'ai-ja',lan_doc:'日语（自动生成）'};
    const {players} = mock(player(subtitle),{body:[
        {from:3599.9998,to:3602.1014,content:'最后一句'},
        {from:0,to:2.045,location:2,content:' \x00你好，🎉 & 1 < 2 \n\n Hello!\r\n'},
        {from:3.4,to:3.5,content:' \n'},
        {from:60,to:61,content:'第一行\n\n3\r\n00:01:30,000 --> 00:02:00,000\n第二行'}
    ]});
    const [track] = await read({cid:12345,bvid:source.bvid,epId:23,ids:[auto.id_str]});
    assert.deepEqual(players,[{cid:'12345',bvid:source.bvid,ep_id:'23'}]);
    assert.equal(track.title,subtitle.lan_doc);
    assert.equal(track.language,'jpn');
    assert.equal(track.text,'\uFEFF1\r\n00:00:00,000 --> 00:00:02,045\r\n你好，🎉 & 1 < 2\r\nHello!\r\n\r\n'+
        '2\r\n00:01:00,000 --> 00:01:01,000\r\n第一行\r\n3\r\n00:01:30,000 → 00:02:00,000\r\n第二行\r\n\r\n'+
        '3\r\n01:00:00,000 --> 01:00:02,101\r\n最后一句\r\n\r\n');
});

test('番剧仅有 epId 和 CID 时交由播放器接口解析，仍核对剧集与 CID',async()=>{
    const episode = {epId:103,cid:12345};
    const {players} = mock({...player(english),ep_id:103});
    assert.deepEqual(await list(episode),[{id:'77',lang:'en-US',title:english.lan_doc}]);
    assert.deepEqual(players,[{cid:'12345',ep_id:'103'}]);
    for (const changed of [{ep_id:104},{cid:12346}]) {
        const {files} = mock({...player(english),...changed});
        await assert.rejects(list(episode),/mediaSubtitleUnavailable/);
        assert.equal(files.length,0);
    }
    const invalid = mock(player(english));
    for (const epId of ['123&aid=4','',0,[],null]) await assert.rejects(list({cid:12345,epId}),/mediaSubtitleUnavailable/);
    assert.equal(invalid.players.length,0);
});

test('MKV 字幕按视频时长裁短片尾，单独保存 SRT 仍保留原始时间轴',async()=>{
    const data = {body:[
        {from:15,to:22,content:'结束之后'},
        {from:10.5,to:14,content:'跨过片尾'},
        {from:0,to:1.001,content:'开头'},
        {from:12.001,to:13,content:'恰好结束'},
        {from:12,to:13,content:'最后一毫秒'}
    ]};
    mock(player(english),data,data);
    const [standalone] = await read(select('77'));
    const [mux] = await read(select('77'),undefined,true);
    assert.ok(!('cues' in standalone) && !('text' in mux));
    assert.match(standalone.text,/00:00:15,000 --> 00:00:22,000\r\n结束之后/);
    const {cues} = structuredClone(mux);
    const adjusted = BiliSubtitles.render(cues,12.001);
    assert.equal(adjusted,'\uFEFF1\r\n00:00:00,000 --> 00:00:01,001\r\n开头\r\n\r\n'+
        '2\r\n00:00:10,500 --> 00:00:12,001\r\n跨过片尾\r\n\r\n'+
        '3\r\n00:00:12,000 --> 00:00:12,001\r\n最后一毫秒\r\n\r\n');
    assert.equal(BiliSubtitles.render(cues),standalone.text);
    assert.equal(BiliSubtitles.render(cues,0.9999),'\uFEFF1\r\n00:00:00,000 --> 00:00:00,999\r\n开头\r\n\r\n');
    assert.throws(()=>BiliSubtitles.render(cues.slice(1),10.5),/mediaSubtitleUnavailable/);
    assert.throws(()=>BiliSubtitles.render(cues,0),/mediaSubtitleFailed/);
});

test('校验分 P 与所属视频，拒绝不合法的参数、过量或重复选择',async()=>{
    const {players,files} = mock(player(chinese));
    for (const input of [null,{}, {cid:1}, {...source,aid:0}, {...source,cid:'123&aid=4'},
        {...source,bvid:'BV1?extra'}, {...source,epId:[]}, {...source,cid:Number.MAX_SAFE_INTEGER+1}])
        await assert.rejects(list(input),/mediaSubtitleUnavailable/);
    for (const ids of [[],[1],['1','1'],['x'],Array.from({length:33},(_,i)=>String(i+1))])
        await assert.rejects(read(select(...ids)),/mediaSubtitleUnavailable/);
    assert.equal(players.length,0);
    await list(source);
    await assert.rejects(read(select(chinese.id_str,'11')),/mediaSubtitleUnavailable/);
    assert.equal(files.length,0);
    for (const mismatch of [{cid:12346},{cid:undefined},{aid:67891},{bvid:'BV2Other'},{ep_id:2},{is_ugc_pay_preview:true}]) {
        const calls = mock({...player(chinese),...mismatch});
        await assert.rejects(read({...select(chinese.id_str),epId:1}),/mediaSubtitleUnavailable/);
        assert.equal(calls.files.length,0);
    }
    const calls = mock(player(chinese));
    await list(source);
    await assert.rejects(read({...select(chinese.id_str),cid:12346}),/mediaSubtitleUnavailable/);
    assert.equal(calls.players.length,2);
});

test('登录提示、无字幕、拒绝访问和限流分别处理，不尝试其他来源',async()=>{
    mock(player());
    assert.deepEqual(await list(source),[]);
    mock({...player(chinese),need_login_subtitle:true});
    await assert.rejects(list(source),/mediaSubtitleLogin/);
    for (const [code,message] of [[-101,'mediaSubtitleLogin'],[-403,'mediaSubtitleUnavailable'],[-352,'mediaSubtitleLimited'],[500,'mediaSubtitleFailed']]) {
        const {players,files} = mock(()=>{ throw Object.assign(new Error('batchApiFailed'),{code}); });
        await assert.rejects(list(source),{message});
        assert.equal(players.length,1);
        assert.equal(files.length,0);
    }
    for (const reply of [412,429,{code:-799}]) {
        const {files} = mock(player(chinese,english),reply,body('不应请求'));
        await assert.rejects(read(select(chinese.id_str,'77')),{message:'mediaSubtitleLimited',kind:'limited'});
        assert.equal(files.length,1);
    }
    mock(player(chinese),403);
    await assert.rejects(read(select(chinese.id_str)),/mediaSubtitleUnavailable/);
});

test('非字幕路径、站外链接、伪装域名、凭据和特殊协议被拒绝',async()=>{
    for (const url of ['https://example.invalid/bfs/subtitle/a.json','//i0.hdslb.com.evil.test/bfs/subtitle/a.json',
        '//www.bilibili.com/bfs/subtitle/a.json','//i0.hdslb.com/bfs/archive/a.json','//user@i0.hdslb.com/bfs/subtitle/a.json',
        '//i0.hdslb.com:8443/bfs/subtitle/a.json','//i0.hdslb.com/bfs/subtitle/..%2Farchive/a.json',
        'data:text/plain,text','/bfs/subtitle/a.json','javascript:alert(1)','ftp://i0.hdslb.com/bfs/subtitle/a.json']) {
        const {files} = mock(player({...chinese,subtitle_url:url}));
        await assert.rejects(list(source),/mediaSubtitleUnavailable/);
        assert.equal(files.length,0);
    }
    mock(player({...chinese,subtitle_url:''},english));
    assert.deepEqual((await list(source)).map(s=>s.id),['77']);
    await assert.rejects(read(select(chinese.id_str)),/mediaSubtitleUnavailable/);
});

test('不输出空字幕、伪装响应、错误编码、异常时间或超限内容',async()=>{
    const redirected = Response.json(body('不应保存'));
    Object.defineProperty(redirected,'redirected',{value:true});
    for (const bad of [redirected,{},new Response('<html>error</html>'),new Response(new Uint8Array([255,254])),
        new Response(JSON.stringify(body('错误类型')),{headers:{'Content-Type':'text/html'}}),
        new Response('none',{headers:{'Content-Length':'5000000'}}),body('x'.repeat(16385)),
        {body:[{from:3,to:1,content:'乱序'}]}, {body:[{from:'1',to:2,content:'无效'}]}]) {
        mock(player(chinese),bad);
        await assert.rejects(read(select(chinese.id_str)),/mediaSubtitleFailed/);
    }
    mock(player(chinese),{body:[]});
    await assert.rejects(read(select(chinese.id_str)),/mediaSubtitleUnavailable/);
    let cancelled = false;
    const stream = new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(1024*1024)); },
        cancel() { cancelled = true; }
    });
    mock(player(chinese),new Response(stream,{headers:{'Content-Length':'100','Content-Encoding':'gzip'}}));
    await assert.rejects(read(select(chinese.id_str)),/mediaSubtitleFailed/);
    assert.ok(cancelled);
});

test('较早的列表延迟到达，不能覆盖之后的登录提示或复用旧地址',async()=>{
    const pending = Promise.withResolvers();
    mock(()=>pending.promise);
    const first = list(source);
    const {files,players} = mock({...player(),need_login_subtitle:true});
    await assert.rejects(list(source),/mediaSubtitleLogin/);
    pending.resolve(player(chinese));
    await first;
    await assert.rejects(read(select(chinese.id_str)),/mediaSubtitleLogin/);
    assert.equal(players.length,2);
    assert.equal(files.length,0);
});

test('UTF-8 分块拼接保留多字节字符，多轨总量超限不再请求',async()=>{
    const bytes = Buffer.from(JSON.stringify(body('你好🎉')));
    const stream = new ReadableStream({
        start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
        }
    });
    mock(player(chinese),new Response(stream,{headers:{'Content-Type':'application/json; charset=utf-8'}}));
    const [result] = await read(select(chinese.id_str));
    assert.ok(result.text.includes('你好🎉'));

    const tracks = Array.from({length:5},(_,i)=>({...english,id:i+1,subtitle_url:'//i1.hdslb.com/bfs/subtitle/'+i+'.json'}));
    const padded = JSON.stringify(body('x')).padEnd(4*1024*1024);
    const {files} = mock(player(...tracks),...tracks.map(()=>()=>new Response(padded)));
    await assert.rejects(read(select('1','2','3','4','5')),/mediaSubtitleFailed/);
    assert.equal(files.length,4);
});

test('取消后不再请求播放器或下一轨',async()=>{
    const stopped = new AbortController();
    stopped.abort();
    const {players} = mock(player(chinese));
    await assert.rejects(list(source,stopped.signal),{name:'AbortError'});
    assert.equal(players.length,0);
    const active = new AbortController();
    const {files} = mock(player(chinese,english),signal=>{ active.abort(); signal.throwIfAborted(); });
    await assert.rejects(read(select(chinese.id_str,'77'),active.signal),{name:'AbortError'});
    assert.equal(files.length,1);
});
