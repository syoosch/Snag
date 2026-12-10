'use strict';

const ImageViewer = (() => {
    const dialog = document.getElementById('image-viewer');
    const control = name => document.getElementById('viewer-' + name);
    const check = control('select'), prev = control('prev'), next = control('next');
    let mainList = [], smallList = [], small = false;
    let keys = [], currentKey, stopPreview, displayedUrl, originalSource;
    const list = () => small ? smallList : mainList;
    const current = () => list().find(group => group.key === currentKey);

    function updateTitle(group) {
        const track = group.tracks[0];
        const name = originalSource && !G.TitleName && track.image?.savedName === undefined ?
            SnagImageSources.filename({...SidebarImages.naming(group,track),...originalSource}) : title(group,track.record);
        const heading = control('title');
        if (heading.textContent !== name) {
            heading.textContent = name;
            heading.title = name;
            control('image').alt = name;
        }
    }
    function load(group, original = false) {
        stopPreview?.();
        const track = group.tracks[0], record = track.record;
        const img = control('image');
        img.hidden = true;
        img.removeAttribute('src');
        displayedUrl = record.url;
        originalSource = undefined;
        updateTitle(group);
        control('meta').textContent = '';
        control('status').textContent = i18n.sidePreviewLoading;
        control('original').hidden = !group.originals?.length;
        stopPreview = imagePreview(img, group, original, (values, url) => {
            control('status').textContent = values ? '' : i18n.sidePreviewUnavailable;
            img.hidden = !values;
            if (!values) return;
            const captured = url === record.url ? track.image : null;
            if (original && (url !== record.url || values.serverName || values.responseUrl && values.responseUrl !== record.url)) {
                originalSource = {url:values.responseUrl || url,serverName:values.serverName,type:values.type};
                updateTitle(current() || group);
            }
            const format = values.type ? SnagFormat.extension({type:values.type}).toUpperCase() : captured?.format;
            control('meta').textContent = [
                original && !group.originals.includes(url) && i18n.imageUsedCapture,
                values.width + ' × ' + values.height, format, bytes(values.size || captured?.size || undefined)
            ].filter(Boolean).join(' · ');
        });
    }
    function syncControls() {
        const index = keys.indexOf(currentKey);
        check.checked = selections.has(currentKey);
        prev.disabled = index < 1;
        next.disabled = index === keys.length - 1;
        const position = (index + 1) + ' / ' + keys.length;
        if (control('position').textContent !== position) control('position').textContent = position;
    }
    function move(step) {
        const key = keys[keys.indexOf(currentKey) + step];
        if (!key) return;
        currentKey = key;
        syncControls();
        load(current());
        if (!dialog.contains(document.activeElement)) check.focus({preventScroll:true});
    }
    function open(group) {
        if (dialog.open) return;
        small = smallList.some(item => item.key === group.key);
        keys = list().filter(item => item.kind === 'image').map(item => item.key);
        if (!keys.includes(group.key)) return;
        currentKey = group.key;
        syncControls();
        dialog.showModal();
        load(group);
    }
    function close(restore = true) {
        if (!dialog.open) return;
        const key = currentKey, index = list().findIndex(item => item.key === key);
        stopPreview?.();
        stopPreview = null;
        control('image').removeAttribute('src');
        keys = [];
        currentKey = displayedUrl = originalSource = undefined;
        dialog.close();
        if (!restore) return;
        if (index >= limit) {
            limit = 45 * Math.ceil((index + 1) / 45);
            render();
        }
        const thumb = rows.get(key)?.node.querySelector('.thumb');
        if (!thumb) {
            filterButtons.get(filter)?.focus({preventScroll:true});
            return;
        }
        thumb.focus({preventScroll:true});
        const footer = document.getElementById('batch');
        thumb.style.scrollMarginBottom = (footer.offsetHeight + 8) + 'px';
        thumb.scrollIntoView({block:'nearest', inline:'nearest'});
        thumb.style.removeProperty('scroll-margin-bottom');
    }
    // Freeze the browsing order while open. Page mutations can remove entries or replace their sources.
    function update(main, icons) {
        mainList = main;
        smallList = icons;
        if (!dialog.open) return;
        const available = new Map(list().filter(item => item.kind === 'image').map(item => [item.key, item]));
        const index = keys.indexOf(currentKey);
        keys = keys.filter(key => available.has(key));
        if (!keys.length) { close(); return; }
        if (!available.has(currentKey)) {
            currentKey = keys[Math.min(index, keys.length - 1)];
            load(available.get(currentKey));
        } else if (displayedUrl !== available.get(currentKey).tracks[0].record.url) {
            load(available.get(currentKey));
        } else updateTitle(available.get(currentKey));
        control('original').hidden = !available.get(currentKey).originals?.length;
        syncControls();
    }
    prev.onclick = () => move(-1);
    next.onclick = () => move(1);
    check.onchange = () => setGroupSelected(currentKey, check.checked);
    control('close').onclick = () => close();
    control('original').onclick = () => load(current(), true);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            move(event.key === 'ArrowLeft' ? -1 : 1);
        } else if (event.key === ' ') {
            event.preventDefault();
            if (!event.repeat) check.click();
        }
    });
    return {open, close, update};
})();
