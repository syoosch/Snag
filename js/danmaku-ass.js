'use strict';

globalThis.DanmakuASS = (() => {
    function timestamp(cs) {
        const pad = n => String(n).padStart(2,'0');
        return Math.floor(cs/360000)+':'+pad(Math.floor(cs/6000)%60)+':'+pad(Math.floor(cs/100)%60)+'.'+pad(cs%100);
    }
    function header(width,height) {
        return [
            '\uFEFF[Script Info]',
            'ScriptType: v4.00+',
            'PlayResX: '+width,
            'PlayResY: '+height,
            'WrapStyle: 2',
            'ScaledBorderAndShadow: yes',
            'YCbCr Matrix: None',
            '',
            '[V4+ Styles]',
            'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
            'Style: Danmaku,Microsoft YaHei,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1',
            '',
            '[Events]',
            'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
        ].join('\r\n');
    }
    function plainText(value) {
        if (typeof value !== 'string') return '';
        // ASS has no portable escape for literal braces. Never let user text
        // open a new override block, insert a hard break or create an event.
        const text = value.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufeff]+/g,' ').trim()
            .replaceAll('{','｛').replaceAll('}','｝').replaceAll('\\','＼');
        if (text.length <= 256) return text;
        const chars = Array.from(text);
        return chars.length <= 256 ? text : chars.slice(0,255).join('')+'…';
    }
    function colorTag(color) {
        if (!Number.isInteger(color) || color < 0 || color > 0xffffff) color = 0xffffff;
        const r = color >> 16, g = color >> 8 & 255, b = color & 255;
        const bgr = (b << 16 | g << 8 | r).toString(16).padStart(6,'0').toUpperCase();
        const lightOutline = 299*r+587*g+114*b < 96000;
        return '\\c&H'+bgr+'&'+(lightOutline ? '\\3c&HFFFFFF&' : '');
    }
    function emWidth(text) {
        let total = 0;
        for (const char of text) total += /^[\x20-\x7e]$/.test(char) && !/[MW@%]/.test(char) ? 0.72 : 1.08;
        return total;
    }
    // Occupancy is tracked in 8-pixel strips so a large font can span
    // multiple strips. Opposite directions and fixed text cannot share one.
    function place(strips,span,event,bottom) {
        let free = 0;
        for (let i = 0; i < strips.length; i++) {
            const at = bottom ? strips.length-1-i : i;
            const prev = strips[at];
            const follows = event.direction && event.direction === prev?.direction;
            if (prev && event.start < (follows ? prev.next : prev.end)) free = 0;
            else if (++free === span) {
                const first = bottom ? at : at+1-span;
                strips.fill(event,first,first+span);
                return 20+first*8;
            }
        }
    }
    function displayable(row) {
        return [1,2,3,4,5,6].includes(row?.mode) && Number.isFinite(row.time) && row.time >= 0 && !!plainText(row.text);
    }
    function render(rows,{duration,begin=0,width,height} = {}) {
        // Scale fonts against the short edge for both vertical and horizontal video.
        const ratio = width > 0 && height > 0 && Number.isFinite(width/height) ?
            Math.max(1/3,Math.min(3,width/height)) : 16/9;
        const w = Math.round(1080*Math.max(1,ratio)), h = Math.round(1080*Math.max(1,1/ratio));
        const strips = new Array(Math.floor((h*0.8-20)/8)); // Keep the lower fifth clear for subtitles.
        const limit = duration > 0 ? Math.floor(duration*100+1e-7) : Infinity;
        const lines = [header(w,h)];
        // All comments travel at the same speed. Once a tail clears the
        // entrance, a longer comment behind it cannot catch up.
        const speed = Math.round(w/620); // pixels per centisecond
        for (const row of rows) {
            if (![1,2,3,4,5,6].includes(row?.mode) || !Number.isFinite(row.time) || row.time < 0) continue;
            const start = Math.round((row.time-begin*1000)/10);
            if (start >= limit) break;
            const text = plainText(row.text);
            if (!text) continue;
            const direction = row.mode === 6 ? 1 : row.mode <= 3 ? -1 : 0;
            let size = row.size > 0 ? Math.max(28,Math.min(72,Math.round(row.size*48/25))) : 48;
            const units = emWidth(text);
            let scale = '';
            if (!direction) {
                const fit = (w-40)/units;
                size = Math.max(24,Math.min(size,Math.floor(fit)));
                if (fit < size) scale = '\\fscx'+Math.floor(100*fit/size);
            }
            const length = Math.ceil(units*size)+8;
            const end = Math.min(limit,start+(direction ? Math.ceil((w+length)/speed) : 420));
            if (end <= 0) continue;
            const next = start+Math.max(135,Math.ceil((length+28)/speed));
            const y = place(strips,Math.ceil((size+12)/8),{start,end,direction,next},row.mode === 4);
            if (y === undefined) continue;
            let position;
            if (direction) {
                const x = direction < 0 ? w : 0;
                // Keep in-flight comments at their original position on both boundaries.
                const from = x+direction*speed*Math.max(0,-start);
                const to = x+direction*speed*(end-start);
                position = (direction < 0 ? '\\an7' : '\\an9')+'\\move('+[from,y,to,y].join(',')+')';
            } else position = '\\an8\\pos('+Math.round(w/2)+','+y+')';
            const tags = position+'\\fs'+size+scale+colorTag(row.color);
            lines.push('Dialogue: 0,'+timestamp(Math.max(0,start))+','+timestamp(end)+',Danmaku,,0,0,0,,{'+tags+'}'+text);
        }
        return {text:lines.join('\r\n')+'\r\n',count:lines.length-1};
    }
    return {render,displayable};
})();
