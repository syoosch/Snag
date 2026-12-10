'use strict';

globalThis.MediaClip = (() => {
    function parse(text) {
        if (!/^\d+(?::[0-5]\d){0,2}(?:\.\d{1,3})?$/.test(text)) return NaN;
        const seconds = text.split(':').reduce((sum,part)=>sum*60+Number(part),0);
        return Number.isSafeInteger(Math.round(seconds*1000)) ? seconds : NaN;
    }
    function valid(clip,duration) {
        if (!clip) return false;
        const {start,end} = clip;
        const finite = n => Number.isFinite(n) && n>=0 && Number.isSafeInteger(Math.round(n*1000));
        if (!finite(start) || end!==null && (!finite(end) || end<=start)) return false;
        if (duration>0 && (start>=duration || end!==null && end>duration)) return false;
        // The form displays milliseconds. Entering the displayed end keeps the entire source.
        return start>0 || end!==null && !(duration>0 && end>=Math.floor(duration*1000)/1000);
    }
    function range(from,to,duration) {
        from=from.trim(); to=to.trim();
        const start=from ? parse(from) : 0, end=to ? parse(to) : null;
        if (!Number.isFinite(start)) return {error:'mediaClipTimeFormat',field:'start'};
        if (to && !Number.isFinite(end)) return {error:'mediaClipTimeFormat',field:'end'};
        if (duration>0 && (start>=duration || end!==null && end>duration))
            return {error:'mediaClipOutside',field:start>=duration ? 'start' : 'end'};
        if (end!==null && end<=start) return {error:'mediaClipOrder',field:'end'};
        if (!valid({start,end},duration)) return {error:'mediaClipNoTrim',field:'start'};
        return {clip:{start,end}};
    }
    function clock(time) {
        const ms=Math.round(time*1000), total=Math.floor(ms/1000);
        const pad=n=>String(n).padStart(2,'0');
        const hours=Math.floor(total/3600);
        const fraction=String(ms%1000).padStart(3,'0').replace(/0+$/,'');
        return (hours ? hours+':' : '')+pad(Math.floor(total/60)%60)+':'+pad(total%60)+(fraction ? '.'+fraction : '');
    }
    function marker({start,end}) {
        return '['+clock(start).replaceAll(':','-')+'_'+(end===null ? 'end' : clock(end).replaceAll(':','-'))+']';
    }
    return {valid,range,clock,marker};
})();
