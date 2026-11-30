// Loaded with the floating tools, in the same frame and execution world.
function setupSnagPanel(panel, contentId) {
    const css = `
.snag-float {
    color-scheme:light dark;
    --panel:#fff; --ink:#20232e; --muted:#586172; --line:#b7becb; --hover:#eef0f4; --accent:#5049a8; --on-accent:#fff;
    position:fixed; z-index:2147483646; top:10%; right:8px;
    box-sizing:border-box; width:max-content; max-width:min(24rem,calc(100% - 16px)); max-height:calc(90% - 8px);
    overflow:auto; overflow-wrap:anywhere; padding:10px; border:1px solid var(--line); border-radius:12px;
    background:var(--panel); color:var(--ink); box-shadow:0 6px 24px #14152229;
    font:13px/1.5 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif; user-select:none; text-align:start;
}
.snag-float.dragged {
    inset:var(--drag-y) auto auto var(--drag-x);
    translate:calc(0% - var(--drag-x)) calc(0% - var(--drag-y));
}
@media (prefers-color-scheme:dark) {
    .snag-float {--panel:#22252d;--ink:#f0f1f5;--muted:#b2b8c8;--line:#636c7d;--hover:#2d313c;--accent:#beb8ff;--on-accent:#211e3d}
}
.snag-float *, .snag-float *::before {box-sizing:border-box}
.snag-float .panel-toggle {display:inline-flex;align-items:center;gap:8px;padding:2px 4px;border:0;background:transparent;color:var(--ink);font-weight:650;cursor:grab;touch-action:none}
.snag-float .panel-toggle:active {cursor:grabbing}
.snag-float .panel-toggle[aria-expanded=false] span,.snag-float [hidden] {display:none!important}
.snag-float .panel-toggle img {width:22px;height:22px;pointer-events:none}
.snag-float > div {gap:5px;margin-top:6px}
.snag-float :is(button,select) {max-width:100%;min-height:28px;padding:3px 7px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--ink);font:inherit;cursor:pointer}
.snag-float :is(button,summary):hover {background:var(--hover)}
.snag-float :is(#download,#start) {font-weight:600;background:var(--accent);color:var(--on-accent);border-color:transparent}
.snag-float :is(button,select,input,summary,[tabindex]):focus-visible {outline:2px solid var(--accent);outline-offset:1px}
.snag-float label {display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-height:26px;cursor:pointer}
.snag-float input[type=checkbox] {width:15px;height:15px;margin:0 3px 0 0;accent-color:var(--accent)}
.snag-float details {max-width:100%;width:100%;border-top:1px solid var(--line);padding-top:4px}
.snag-float summary {color:var(--muted);cursor:pointer}
.snag-float #tips {font-weight:600}
`;
    const root = panel.getRootNode();
    if (root instanceof ShadowRoot && 'adoptedStyleSheets' in root) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        root.adoptedStyleSheets = [...root.adoptedStyleSheets,sheet];
    } else {
        const style = document.createElement('style');
        style.textContent = css;
        panel.append(style);
    }
    panel.classList.add('snag-float');
    const content = panel.querySelector('#'+contentId), logo = panel.querySelector('img');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'panel-toggle';
    toggle.title = window.SnagI18n?.togglePanel || 'Toggle Snag panel';
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-controls',contentId);
    toggle.setAttribute('aria-expanded','true');
    const name = document.createElement('span');
    name.textContent = 'Snag';
    logo.replaceWith(toggle);
    toggle.append(logo,name);
    const toggleContent = () => {
        content.hidden = !content.hidden;
        toggle.setAttribute('aria-expanded',String(!content.hidden));
        toggle.focus({preventScroll:true});
    };
    panel.querySelector('#hide').onclick = toggleContent;
    let drag, moved = false;
    // Anchor each axis to the same fraction of the viewport and the panel, even after either resizes.
    const fraction = (position,space) => (space > 0 ? 100*Math.max(0,Math.min(1,position/space)) : 0)+'%';
    toggle.onpointerdown = event => {
        if (event.button !== 0 || !event.isPrimary) return;
        const box = panel.getBoundingClientRect();
        const viewport = document.compatMode === 'BackCompat' ? document.body : document.documentElement;
        drag = {x:event.clientX,y:event.clientY,left:box.left,top:box.top,
            roomX:viewport.clientWidth-box.width,roomY:viewport.clientHeight-box.height};
        moved = false;
        toggle.setPointerCapture(event.pointerId);
    };
    toggle.onpointermove = event => {
        if (!drag || !event.isPrimary) return;
        const dx = event.clientX-drag.x, dy = event.clientY-drag.y;
        if (!moved && Math.hypot(dx,dy) < 4) return;
        moved = true;
        panel.style.setProperty('--drag-x',fraction(drag.left+dx,drag.roomX));
        panel.style.setProperty('--drag-y',fraction(drag.top+dy,drag.roomY));
        panel.classList.add('dragged');
    };
    toggle.onlostpointercapture = () => { drag = null; };
    toggle.onclick = event => { if (!event.detail || !moved) toggleContent(); };
}
