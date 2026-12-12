'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
require('../js/danmaku-ass');

function row(mode,time = 0,text = '你好，世界',size = 25,color = 0xffffff) {
    return {mode,time,text,size,color};
}
function events(rows,options) {
    const {text,count} = DanmakuASS.render(rows,options);
    const lines = text.split('\r\n').filter(line => line.startsWith('Dialogue: '));
    assert.equal(lines.length,count);
    return lines;
}
function path(line) {
    return /\\(?:pos|move)\(([^)]+)\)/.exec(line)[1].split(',').map(Number);
}

test('UTF-8 ASS、滚动方向、固定位置、描边和 BGR 颜色',()=>{
    const rows = [row(1,0,'弹幕',25,0x1234ab),row(2),row(3),row(4),row(5),row(6,0,'反向',36,0)];
    const {text} = DanmakuASS.render(rows);
    assert.deepEqual([...Buffer.from(text).subarray(0,3)],[239,187,191]);
    assert.ok(text.startsWith('\uFEFF[Script Info]\r\n'));
    assert.match(text,/PlayResX: 1920\r\nPlayResY: 1080/);
    assert.match(text,/Style: Danmaku,Microsoft YaHei,/);
    assert.ok(text.endsWith('\r\n'));
    const lines = events(rows);
    assert.equal(lines.length,6);
    for (const line of lines.slice(0,3)) {
        const [from,y,to,endY] = path(line);
        assert.ok(from === 1920 && to < 0 && y === endY);
        assert.match(line,/\\an7\\move/);
    }
    assert.match(lines[0],/\\fs48\\c&HAB3412&/);
    const [bottomX,bottomY] = path(lines[3]), [topX,topY] = path(lines[4]);
    assert.ok(bottomX === 960 && topX === 960 && topY < bottomY && bottomY+48 < 1080*0.8);
    const [from,y,to,endY] = path(lines[5]);
    assert.ok(from === 0 && to > 1920 && y === endY);
    assert.match(lines[5],/\\an9\\move/);
    assert.match(lines[5],/\\fs69\\c&H000000&\\3c&HFFFFFF&/);
});

test('片段开头已在画面中的正向、反向和固定弹幕继续显示，末尾不延长',()=>{
    const rows = [row(1,40000),row(4,56000),row(1,57000),row(6,57000),row(5,60500),row(1,61000)];
    const lines = events(rows,{begin:58,duration:3});
    assert.equal(lines.length,4);
    assert.match(lines[0],/0:00:00.00,0:00:02.20/);
    assert.match(lines[1],/0:00:00.00,0:00:03.00/);
    assert.deepEqual(path(lines[1]).filter((_,i)=>!(i%2)),[1620,720]);
    assert.deepEqual(path(lines[2]).filter((_,i)=>!(i%2)),[300,1200]);
    assert.match(lines[3],/0:00:02.50,0:00:03.00/);
});

test('竖屏按短边缩放，长固定弹幕限制在画面内',()=>{
    const rows = [row(5,0,'长'.repeat(55)),row(4),row(1)];
    const options = {width:720,height:1280};
    assert.match(DanmakuASS.render(rows,options).text,/PlayResX: 1080\r\nPlayResY: 1920/);
    const [top,bottom,moving] = events(rows,options);
    assert.match(top,/\\fs24\\fscx\d+/);
    assert.equal(path(top)[0],540);
    assert.ok(path(bottom)[1] > 1400 && path(bottom)[1]+48 <= 1920*0.8);
    assert.equal(path(moving)[0],1080);
    assert.match(moving,/\\fs48/);
});

test('厘秒进位，片尾截短轨迹，不延长视频或突然加速',()=>{
    const rows = [row(5,3599996),row(1,3601234),row(6,3601235),row(5,3602239),row(4,3605000)];
    const lines = events(rows,{duration:3602.239});
    assert.equal(lines.length,3);
    assert.match(lines[0],/^Dialogue: 0,1:00:00\.00,1:00:02\.23,/);
    assert.match(lines[1],/^Dialogue: 0,1:00:01\.23,1:00:02\.23,/);
    assert.match(lines[2],/^Dialogue: 0,1:00:01\.24,1:00:02\.23,/);
    assert.equal(path(lines[1])[2],1920-300);
    assert.equal(path(lines[2])[2],297);
    assert.equal(events([row(1,0)],{duration:0.002}).length,0);
    assert.equal(events([row(1,0)],{duration:0}).length,1);
});

test('过滤高级、代码和空白弹幕，正文不能注入 ASS 指令或新事件',()=>{
    const payload = '中文,🎉{\\pos(1,1)}\\N\\h\r\nDialogue: 9,\x00[Events]\u2028结尾';
    const rows = [row(8,0,'代码'),row(7),row(9),row(0),row(1,-1),row(1,NaN),row(1,0,'\t\n\x00'),row(1,0,payload)];
    const [only,...rest] = events(rows);
    assert.equal(rest.length,0);
    assert.ok(only.endsWith('中文,🎉｛＼pos(1,1)｝＼N＼h Dialogue: 9, [Events] 结尾'));
    assert.doesNotMatch(only.slice(only.indexOf('}')+1),/[\\{}\x00-\x1f\u2028\u2029]/);
    assert.equal(DanmakuASS.render([]).count,0);
});

test('同向可跟随，反向与固定弹幕避让，长弹幕尾部离开后才能复用',()=>{
    const rows = [row(1,0,'宽'.repeat(20)),row(1,1400),row(1,4000),row(6,4100),row(5,4200),row(5,13000)];
    const [first,early,later,reverse,fixed,last] = events(rows).map(line => path(line)[1]);
    assert.notEqual(early,first);
    assert.equal(later,first);
    assert.equal(new Set([first,early,reverse,fixed]).size,4);
    assert.equal(last,first);
});

test('高密度时限制同屏数量，给字幕留出空间，不延后未展示的弹幕',()=>{
    const rows = Array.from({length:5000},(_,i) => row(1,0,'第'+i+'条',i%2 ? 36 : 25));
    const lines = events([...rows,row(1,30000,'下一段')]);
    assert.ok(lines.length > 5 && lines.length < 20);
    let bottom = 0;
    for (const line of lines.slice(0,-1)) {
        const y = path(line)[1], size = Number(/\\fs(\d+)/.exec(line)[1]);
        assert.ok(y >= bottom);
        bottom = y+size+12;
    }
    assert.ok(bottom <= 1080*0.8);
    assert.match(lines.at(-1),/^Dialogue: 0,0:00:30\.00,.*下一段$/);
});
