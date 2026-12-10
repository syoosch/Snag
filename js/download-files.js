'use strict';

const SnagDownloadFiles = (() => {
    const missingError = error => /invalid download\s*id|file (?:already deleted|not found|does not exist)|ENOENT/i.test(error?.message || '');

    async function perform(operation,file) {
        if (file.state !== 'done' || file.exists !== true || !Number.isInteger(file.fileId) ||
            !['open','show','delete'].includes(operation)) return;
        const id = file.fileId;
        const history = command => chrome.runtime.sendMessage({downloadHistory:command,fileId:id});
        const check = async () => {
            const present = await history('checkFile');
            if (typeof present !== 'boolean') throw new Error('downloadPanelFileActionFailed');
            return present;
        };
        if (operation !== 'open' && !await check()) return;
        try {
            // open() must receive the original click's user gesture. Looking
            // up the journal in the service worker first would lose it.
            if (operation === 'open') await chrome.downloads.open(id);
            else if (operation === 'show') await chrome.downloads.show(id);
            else await chrome.downloads.removeFile(id);
        } catch (error) {
            if (missingError(error)) {await history('fileMissing'); return;}
            // A locked file or a denied open can still be present on disk.
            if (await check()) throw new Error('downloadPanelFileActionFailed');
            return;
        }
        if (operation === 'delete') await history('fileMissing');
        else await check();
    }

    return {perform};
})();
