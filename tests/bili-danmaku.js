'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
require('../js/bili-danmaku');

// Synthetic protobuf packets. No browser, credentials or real comments needed.
function varint(n) {
    n = BigInt(n);
    const bytes = [];
    while (n >= 128n) {
        bytes.push(Number(n & 127n) | 128);
        n >>= 7n;
    }
    return Buffer.from([...bytes,Number(n)]);
}
const join = (...parts) => Buffer.concat(parts);
const number = (key,value) => join(varint(key*8),varint(value));
function data(key,value) {
    const bytes = Buffer.from(value);
    return join(varint(key*8+2),varint(bytes.length),bytes);
}
const view = total => data(4,join(number(1,360000),number(2,total)));
const row = (id,time,text) => data(1,join(number(1,id),number(2,time),data(7,text)));
const empty = Buffer.alloc(0);
function mock(...responses) {
    const calls = [];
    globalThis.fetchPart = async (file,part,signal) => {
        calls.push({file,part,signal});
        const next = responses.shift();
        if (typeof next === 'function') return next(signal);
        if (typeof next === 'number') throw Object.assign(new Error('mediaSourceFailed'),{sourceFailure:{status:next}});
        if (next instanceof Response) return next;
        if (Buffer.isBuffer(next)) return new Response(next,{headers:{'Content-Type':'application/octet-stream'}});
        throw new Error('Unexpected request');
    };
    return calls;
}
const input = {cid:'456',duration:848};
const read = BiliDanmaku.read;

test('只请求给定 CID 的分段，按时间排序并按完整 64 位 ID 去重',async () => {
    const big = 9007199254740992n, text = '你好 & <世界> 🎉';
    const first = data(1,join(number(1,big),number(2,1400),number(3,5),number(4,36),number(5,0),
        data(6,'ab123'),data(7,text),number(8,1728000000),number(9,6),number(11,1),
        data(12,String(big)),number(13,5),data(22,'extra')));
    const second = data(1,join(data(12,'88'),data(7,'开头')));
    const unknown = join(varint(33*8+1),Buffer.alloc(8),varint(88*8+5),Buffer.alloc(4));
    const calls = mock(join(unknown,view(2),data(6,'ignored.bin')),
        join(first,second,row(big+1n,100,text)),join(row(big,360000,'重复'),row(3,362000,'结尾')));
    const progress = [];
    const result = await read({...input,aid:123},new AbortController().signal,(...args) => progress.push(args));
    assert.deepEqual(progress,[[0,2],[1,2],[2,2]]);
    assert.deepEqual(result.map(v => v.id),['88',String(big+1n),String(big),'3']);
    assert.deepEqual(result.map(v => v.time),[0,100,1400,362000]);
    assert.deepEqual(result[2],{id:String(big),time:1400,mode:5,size:36,color:0,text,ctime:1728000000,pool:1,midHash:'ab123',weight:6});
    assert.deepEqual(calls.map(c => c.part.url),['view?type=1&oid=456&pid=123','seg.so?type=1&oid=456&pid=123&segment_index=1',
        'seg.so?type=1&oid=456&pid=123&segment_index=2'].map(path => 'https://api.bilibili.com/x/v2/dm/web/'+path));
    for (const {file,part,signal} of calls) {
        assert.deepEqual(file,{url:part.url,headers:{origin:'https://www.bilibili.com',referer:'https://www.bilibili.com/'}});
        assert.ok(signal instanceof AbortSignal);
    }
});

test('无稿件编号时处理 100 段占位值，空段不影响后续弹幕',async () => {
    const calls = mock(view(100),empty,304,row(55,721000,'第三段'));
    const rows = await read(input);
    assert.deepEqual(rows.map(r => r.text),['第三段']);
    assert.equal(calls.length,4);
    assert.ok(calls.every(c => !c.part.url.includes('pid=')));
    const unknown = mock(view(100));
    await assert.rejects(read({cid:456}),/mediaDanmakuUnavailable/);
    assert.equal(unknown.length,1);
    mock(view(1),empty);
    assert.deepEqual(await read(input),[]);
    mock(view(0));
    assert.deepEqual(await read(input),[]);
});

test('元数据普通失败时按六分钟估算，分段失败时不保存残缺内容',async () => {
    for (const [duration,total] of [[360,1],[360.1,2],[720,2]]) {
        const calls = mock(503,empty,empty);
        assert.deepEqual(await read({cid:456,duration}),[]);
        assert.equal(calls.length,total+1);
    }
    mock(503);
    await assert.rejects(read({cid:456}),/mediaDanmakuFailed/);
    const calls = mock(view(3),row(1,1,'第一段'),500,empty);
    await assert.rejects(read(input),/mediaDanmakuFailed/);
    assert.equal(calls.length,3);
});

test('请求被拒或限流时立即停止，不回退、不重试',async () => {
    for (const code of [412,429,-352,-412,-799]) {
        const reply = code > 0 ? code : Buffer.from(JSON.stringify({code}));
        for (const prefix of [[],[view(2)]]) {
            const calls = mock(...prefix,reply,empty);
            await assert.rejects(read(input),{message:'mediaDanmakuLimited',kind:'limited',code});
            assert.equal(calls.length,prefix.length+1);
        }
    }
    for (const reply of [401,403,404,number(1,1),Response.json({code:-101}),Buffer.from('<!doctype html>'),
        new Response('<html>',{headers:{'Content-Type':'text/html'}})]) {
        const calls = mock(reply);
        await assert.rejects(read(input),/mediaDanmakuUnavailable/);
        assert.equal(calls.length,1);
    }
    mock(view(1),number(2,1));
    await assert.rejects(read(input),/mediaDanmakuUnavailable/);
    const calls = mock();
    for (const cid of [0,-1,'12&pid=42',null,'',{},['12'],Number.MAX_SAFE_INTEGER+1]) {
        await assert.rejects(read({cid}),/mediaDanmakuUnavailable/);
    }
    assert.equal(calls.length,0);
});

test('损坏的分段、错误类型和异常大小不会被当作空弹幕',async () => {
    for (const malformed of [Buffer.from([10,4,8,0]),Buffer.from([0]),Buffer.alloc(12,255),Buffer.from([14]),
        data(1,join(number(1,1),data(7,[255]))),data(1,data(7,'缺少编号')),number(88,1),Response.json({code:-500})]) {
        mock(view(1),malformed);
        await assert.rejects(read(input),/mediaDanmakuFailed/);
    }
    for (const packets of [[view(241)],[view(1),data(1,data(7,Buffer.alloc(65537)))],
        [view(1),Buffer.alloc(4*1024*1024+1)],[new Response(empty,{headers:{'Content-Length':'9800000'}})]]) {
        mock(...packets);
        await assert.rejects(read(input),/mediaDanmakuLarge/);
    }
});

test('多段累计大小和解压后的分块响应也受限制',async () => {
    const packet = data(3,Buffer.alloc(4*1024*1024-5));
    const calls = mock(view(9),...Array(9).fill(packet));
    await assert.rejects(read(input),/mediaDanmakuLarge/);
    assert.equal(calls.length,9); // view plus eight packets exceeds 32 MiB
    let cancelled = false;
    const streamed = new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(1<<20)); },
        cancel() { cancelled = true; }
    });
    mock(view(1),new Response(streamed,{headers:{'Content-Length':'1024','Content-Encoding':'gzip'}}));
    await assert.rejects(read(input),/mediaDanmakuLarge/);
    assert.ok(cancelled);
});

test('取消信号在开始前、请求中和分段间都生效',async () => {
    const stopped = new AbortController();
    stopped.abort();
    const zero = mock();
    await assert.rejects(read(input,stopped.signal),{name:'AbortError'});
    assert.equal(zero.length,0);
    const pending = new AbortController();
    const one = mock(signal => {
        pending.abort();
        signal.throwIfAborted();
    });
    await assert.rejects(read(input,pending.signal),{name:'AbortError'});
    assert.equal(one.length,1);
    const running = new AbortController();
    const two = mock(view(2),empty,empty);
    await assert.rejects(read(input,running.signal,done => { if (done === 1) running.abort(); }),{name:'AbortError'});
    assert.equal(two.length,2);
});
