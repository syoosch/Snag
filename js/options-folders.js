'use strict';

(() => {
    const byId = id => document.getElementById(id);
    const status = byId('folder-status'), path = byId('folder-path');
    let revision = 0;
    async function update() {
        const token = ++revision;
        const config = await SnagFolders.settings();
        const local = config.mode === 'local', available = typeof showDirectoryPicker === 'function';
        const allowed = local && await SnagFolders.permission(config.handle);
        if (token !== revision) return;
        byId('folder-current').textContent = local ? config.handle?.name || i18n.folderLocal :
            SnagFolders.displayPath(i18n.folderBrowser,config.relative);
        byId('folder-open').hidden = local || !chrome.downloads?.showDefaultFolder;
        byId('folder-browser').checked = !local;
        byId('folder-local').checked = local;
        byId('folder-local').disabled = byId('folder-pick').disabled = !available;
        path.disabled = local;
        if (document.activeElement !== path) path.value = config.relative;
        byId('folder-authorize').hidden = !local || allowed;
        byId('folder-reset').hidden = !local && !config.relative && !config.handle;
        status.textContent = !available ? i18n.folderUnsupported : local ?
            i18n(allowed ? 'folderReady' : 'folderNeedsGrant',config.handle?.name || '') : '';
    }
    async function choose() {
        const handle = await SnagFolders.pick();
        if (handle) await SnagFolders.configure({...await SnagFolders.settings(),mode:'local',handle});
        await update();
    }
    const action = fn => async () => {
        try { await fn(); }
        catch (error) { await update(); status.textContent = i18n[error.message] || i18n.settingsSaveFailed; }
    };
    byId('folder-local').onchange = action(async () => {
        const config = await SnagFolders.settings();
        if (!config.handle) return choose();
        await SnagFolders.configure({...config,mode:'local'}); await update();
    });
    byId('folder-browser').onchange = action(async () => {
        await SnagFolders.configure({...await SnagFolders.settings(),mode:'browser'}); await update();
    });
    byId('folder-pick').onclick = action(choose);
    byId('folder-open').onclick = action(() => chrome.downloads.showDefaultFolder());
    byId('folder-reset').onclick = action(async () => {
        await SnagFolders.configure({mode:'browser',relative:''}); await update();
    });
    byId('folder-authorize').onclick = action(async () => {
        await SnagFolders.permission((await SnagFolders.settings()).handle,true); await update();
    });
    path.onchange = action(async () => {
        const relative = SnagFolders.relative(path.value);
        path.value = relative;
        await SnagFolders.configure({...await SnagFolders.settings(),relative}); await update();
    });
    new BroadcastChannel('snag-folder-settings').onmessage = update;
    update().catch(() => { status.textContent = i18n.settingsSaveFailed; });
})();
