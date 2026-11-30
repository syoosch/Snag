(function () {
    console.log("recorder.js Start");
    if (document.getElementById("snagRecorder")) { return; }
    const isFirefox = navigator.userAgent.toLowerCase().includes('firefox');


    const Snag = document.createElement("div");
    Snag.setAttribute("id", "snagRecorder");
    Snag.innerHTML = `<img alt="" width="20" height="20" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NCIgaGVpZ2h0PSI2NCIgdmlld0JveD0iMCAwIDY0IDY0Ij48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iNjIiIGhlaWdodD0iNjIiIHJ4PSIxNSIgZmlsbD0iIzM4Mzg3OCIgc3Ryb2tlPSIjNTY1NjkzIi8+PHBhdGggZD0iTTE0IDI3di05YTQgNCAwIDAgMSA0LTRoOW0yMyAyM3Y5YTQgNCAwIDAgMS00IDRoLTkiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2ZmZmFmNCIgc3Ryb2tlLXdpZHRoPSI0LjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjxnIHRyYW5zZm9ybT0icm90YXRlKC0xMiAzMiAzMikiPjxyZWN0IHg9IjE5IiB5PSIyMiIgd2lkdGg9IjI2IiBoZWlnaHQ9IjIwIiByeD0iMyIgZmlsbD0iI2ZmY2E5NCIvPjxwYXRoIGQ9Im0yMiAzOCA3LTggNCA0IDQtNSA1IDl6IiBmaWxsPSIjNzA0OTYxIi8+PC9nPjwvc3ZnPg==" style="-webkit-user-drag: none;width: 20px;">
    <div id="snagRecorderContent" style="display: flex; flex-direction: column; align-items: flex-start;">
        <div id="tips"></div>
        <span data-i18n="selectVideo">选择视频</span> <select id="videoList" style="max-width: 200px;"></select>
        <span data-i18n="recordEncoding">录制编码</span> <select id="mimeTypeList" style="max-width: 200px;"></select>
        <label><input type="checkbox" id="ffmpeg"><span data-i18n="ffmpeg">使用ffmpeg转码</span></label>
        <label><input type="checkbox" id="autoSave1"><span data-i18n="save1hour">1小时保存一次</span></label>
        <label>
            <select id="videoBits">
                <option value="2500000" data-i18n="videoBits">视频码率</option>
                <option value="2500000">2.5 Mbps</option>
                <option value="5000000">5 Mbps</option>
                <option value="8000000">8 Mbps</option>
                <option value="16000000">16 Mbps</option>
            </select>
            <select id="audioBits">
                <option value="128000" data-i18n="audioBits">视频码率</option>
                <option value="128000">128 kbps</option>
                <option value="256000">256 kbps</option>
            </select>
            <select id="frameRate">
                <option value="0" data-i18n="frameRate">帧率</option>
                <option value="25">25 FPS</option>
                <option value="30">30 FPS</option>
                <option value="60">60 FPS</option>
                <option value="120">120 FPS</option>
            </select>
        </label>
        <div>
            <button id="getVideo" data-i18n="readVideo">读取视频</button>
            <button id="start" data-i18n="startRecording">开始录制</button>
            <button id="stop" data-i18n="stopRecording">停止录制</button>
            <button id="hide" data-i18n="hide">隐藏</button>
            <button id="close" data-i18n="close">关闭</button>
        </div>
    </div>
    `;

    // 创建 Shadow DOM 放入Snag
    const divShadow = document.createElement('div');
    const shadowRoot = divShadow.attachShadow({ mode: 'closed' });
    shadowRoot.appendChild(Snag);
    setupSnagPanel(Snag,"snagRecorderContent");
    // 页面插入Shadow DOM
    document.getElementsByTagName('html')[0].appendChild(divShadow);


    const $tips = Snag.querySelector("#tips");
    const $videoList = Snag.querySelector("#videoList");
    const $mimeTypeList = Snag.querySelector("#mimeTypeList");
    const $start = Snag.querySelector("#start");
    const $stop = Snag.querySelector("#stop");
    let videoList = [];
    $tips.innerHTML = i18n("noVideoDetected", "没有检测到视频, 请重新读取");
    let recorder = {};
    let option = { mimeType: 'video/webm;codecs=vp9,opus' };


    Snag.querySelector("#close").addEventListener('click', function (event) {
        recorder?.state && recorder.stop();
        Snag.style.display = "none";
        window.postMessage({ action: "snagCloseScript", script: "recorder.js" });
    });

    function init() {
        clearInterval(autoSave1Timer);
        getVideo();
        $start.style.display = 'inline';
        $stop.style.display = 'none';
    }
    setTimeout(init, 500);

    // #region 视频编码选择
    function setMimeType() {
        function getSupportedMimeTypes(media, types, codecs) {
            const supported = [];
            types.forEach((type) => {
                const mimeType = `${media}/${type}`;
                if (MediaRecorder.isTypeSupported(mimeType)) {
                    supported.push(mimeType);
                }
                codecs.forEach((codec) => [`${mimeType};codecs=${codec}`].forEach(variation => {
                    if (MediaRecorder.isTypeSupported(variation)) {
                        supported.push(variation);
                    }
                }));
            });
            return supported;
        };
        const videoTypes = ["webm", "ogg", "mp4", "x-matroska"];
        const codecs = ["should-not-be-supported", "vp9", "vp8", "avc1", "av1", "h265", "h.265", "h264", "h.264", "opus", "pcm", "aac", "mpeg", "mp4a"];
        const supportedVideos = getSupportedMimeTypes("video", videoTypes, codecs);
        supportedVideos.forEach(function (type) {
            $mimeTypeList.options.add(new Option(type, type));
        });
        option.mimeType = supportedVideos[0];

        $mimeTypeList.addEventListener('change', function (event) {
            if (recorder && recorder.state && recorder.state === 'recording') {
                $tips.innerHTML = i18n("recordingChangeEncoding", "录制中不能更改编码");
                return;
            }
            if (MediaRecorder.isTypeSupported(event.target.value)) {
                option.mimeType = event.target.value;
                $tips.innerHTML = event.target.value;
            } else {
                $tips.innerHTML = i18n("formatNotSupported", "不支持此格式");
            }
        });
    }
    setMimeType();
    // #endregion 视频编码选择

    // 判断是否是真实的媒体元素，过滤掉一些没有实际内容的占位元素
    const isRealMediaElement = (media) => {
        return (media.src || media.currentSrc) ||               // 有地址
            media.currentTime > 0 ||                          // 有播放进度
            media.readyState >= 2 ||                          // 已经加载了部分数据
            (media.videoWidth > 0 || media.videoHeight > 0) || // 有视频尺寸
            media.networkState !== 3;                           // 网络状态不是 NETWORK_NO_SOURCE
    }

    // #region 获取视频列表
    function getVideo() {
        videoList = [];
        $videoList.options.length = 0;
        document.querySelectorAll("video, audio").forEach(function (video, index) {
            if (isRealMediaElement(video)) {
                const rawSrc = video.currentSrc || video.src || "";
                const fileName = rawSrc
                    .split(/[?#]/)[0]
                    .split("/")
                    .pop();
                const src = fileName || `${i18n("video", "视频")}${index + 1}`;
                videoList.push(video);
                $videoList.options.add(new Option(src, index));
            }
        });
        $tips.innerHTML = videoList.length ? i18n("clickToStartRecording", "请点击开始录制") : i18n("noVideoDetected", "没有检测到视频, 请重新读取");
    }
    Snag.querySelector("#getVideo").addEventListener('click', getVideo);
    Snag.querySelector("#stop").addEventListener('click', function () {
        recorder.stop();
    });
    // #endregion 获取视频列表

    // 获取兼容的 captureStream 方法
    let isMozCaptureStream = false;
    function getCaptureStreamMethod(element) {
        if (element.captureStream) {
            return element.captureStream.bind(element);
        }
        if (element.mozCaptureStream) {
            isMozCaptureStream = true;
            return element.mozCaptureStream.bind(element);
        }
        if (element.webkitCaptureStream) {
            return element.webkitCaptureStream.bind(element);
        }
        return null;
    }

    // 每1小时 保存一次
    let autoSave1Timer = null;

    Snag.querySelector("#start").addEventListener('click', function (event) {
        if (!MediaRecorder.isTypeSupported(option.mimeType)) {
            $tips.innerHTML = i18n("formatNotSupported", "不支持此格式");
            return;
        }
        init();
        const index = $videoList.value;
        if (index && videoList[index]) {
            let stream = null;
            try {
                const frameRate = +Snag.querySelector("#frameRate").value;
                const captureStream = getCaptureStreamMethod(videoList[index]);
                if (!captureStream) {
                    throw new Error(i18n("recordingNotSupported", "不支持录制"));
                }
                stream = frameRate ? captureStream(frameRate) : captureStream();

                // Firefox 的 captureStream 录制时没有声音，这里使用 Web Audio API 绕过修补问题
                if (isMozCaptureStream) {
                    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
                    const source = audioCtx.createMediaStreamSource(stream);
                    source.connect(audioCtx.destination);
                }
            } catch (e) {
                console.log(e);
                $tips.innerHTML = i18n("recordingNotSupported", "不支持录制");
                return;
            }
            // 码率
            option.audioBitsPerSecond = +Snag.querySelector("#audioBits").value;
            option.videoBitsPerSecond = +Snag.querySelector("#videoBits").value;

            recorder = new MediaRecorder(stream, option);
            recorder.ondataavailable = function (event) {
                if (Snag.querySelector("#ffmpeg").checked) {
                    window.postMessage({
                        action: "snagFFmpeg",
                        use: "transcode",
                        files: [{ data: URL.createObjectURL(event.data), type: option.mimeType }],
                        title: document.title.trim()
                    });
                    $tips.innerHTML = i18n("clickToStartRecording", "请点击开始录制");
                    return;
                }
                const a = document.createElement('a');
                a.href = URL.createObjectURL(event.data);
                a.download = `${document.title}`;
                a.click();
                a.remove();
                $tips.innerHTML = i18n("downloadCompleted", "下载完成");;
            }
            recorder.onstart = function (event) {
                $stop.style.display = 'inline';
                $start.style.display = 'none';
                $tips.innerHTML = i18n("recording", "视频录制中");

                if (Snag.querySelector("#autoSave1").checked) {
                    autoSave1();
                }
            }
            recorder.onstop = function (event) {
                clearInterval(autoSave1Timer);
                $tips.innerHTML = i18n("stopRecording", "停止录制");
                init();
            }
            recorder.onerror = function (event) {
                init();
                $tips.innerHTML = i18n("recordingFailed", "录制失败");;
                console.log(event);
            };
            try {
                recorder.start();
            } catch (e) {
                $tips.innerHTML = i18n("recordingFailed", "录制失败");
                console.log(e);
                return;
            }
            videoList[index].play();
            setTimeout(() => {
                if (recorder.state === 'recording') {
                    $stop.style.display = 'inline';
                    $start.style.display = 'none';
                    $tips.innerHTML = i18n("recording", "视频录制中");
                }
            }, 500);
        } else {
            $tips.innerHTML = i18n("noVideoDetected", "请确认视频是否存在");
        }
    });

    Snag.querySelector("#autoSave1").addEventListener('change', autoSave1);
    function autoSave1() {
        clearInterval(autoSave1Timer);
        if (Snag.querySelector("#autoSave1").checked && recorder?.state === 'recording') {
            autoSave1Timer = setInterval(function () {
                if (recorder) {
                    recorder.stop();
                    recorder.start();
                }
            }, 3600000);
        }
    }


    // i18n
    if (window.SnagI18n && Snag) {
        Snag.querySelectorAll('[data-i18n]').forEach(function (element) {
            element.innerHTML = window.SnagI18n[element.dataset.i18n] || element.innerHTML;
        });
        Snag.querySelectorAll('[data-i18n-outer]').forEach(function (element) {
            element.outerHTML = window.SnagI18n[element.dataset.i18nOuter] || element.outerHTML;
        });
    }
    function i18n(key, original = "") {
        if (!window.SnagI18n || !Snag) { return original };
        return window.SnagI18n[key] || original;
    }
})();
