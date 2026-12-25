/**
 * Content Script 单入口挂载脚本（MV3 ISOLATED World）
 * - 通过动态 import(chrome.runtime.getURL(...)) 加载原生 ESM 模块
 * - 统一处理全部 CMD_* / EVT_* 消息
 * - 监听 visibilitychange / pointerdown / pagehide / popstate / hashchange + 800ms URL 轮询
 * - 在 /web/geek/chat 且 autoDetectRepliesOnChat 开启时节流执行只读 HR 回复扫描并上报 SYNC_CHAT_REPLIES
 */

(function bootstrapBossJobAssistantContent() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
  if (window.__BJA_CONTENT_MOUNTED__) return;
  window.__BJA_CONTENT_MOUNTED__ = true;

  function reportBootstrapFailure(eventName, err, extra = null) {
    try {
      chrome.runtime
        .sendMessage({
          type: 'APPEND_LOG',
          payload: {
            level: 'error',
            event: eventName,
            reason: err?.message || String(err || '未知内容脚本异常'),
            detail: {
              pathname: String(window.location?.pathname || '').slice(0, 120),
              stack: String(err?.stack || '').slice(0, 400),
              ...(extra || {})
            }
          },
          timestamp: Date.now()
        })
        .catch?.(() => {});
    } catch {
      // 忽略日志上报异常
    }
  }

  (async () => {
    try {
      const [constantsMod, protocolMod, adapterMod, badgeMod, executorMod] = await Promise.all([
        import(chrome.runtime.getURL('src/shared/constants.js')),
        import(chrome.runtime.getURL('src/shared/protocol.js')),
        import(chrome.runtime.getURL('src/content/page-adapter.js')),
        import(chrome.runtime.getURL('src/content/badge-overlay.js')),
        import(chrome.runtime.getURL('src/content/executor.js'))
      ]);

      const { HARD_LIMITS, PAGE_TYPES } = constantsMod;
      const { MSG, fail, ok, sendToBackground } = protocolMod;
      const { createDomPageAdapter } = adapterMod;
      const { createBadgeOverlay } = badgeMod;
      const { createAutoExecutor } = executorMod;

      const adapter = createDomPageAdapter(document, window);
      const badgeOverlay = createBadgeOverlay(document, window);

      const bridge = {
        getStateSnapshot: () => sendToBackground(MSG.GET_STATE_SNAPSHOT),
        getRecords: () => sendToBackground(MSG.GET_RECORDS),
        upsertRecord: (payload) => sendToBackground(MSG.UPSERT_RECORD, payload),
        appendLog: (entry) => sendToBackground(MSG.APPEND_LOG, entry),
        acquireSessionLock: (payload) => sendToBackground(MSG.ACQUIRE_SESSION_LOCK, payload),
        heartbeatSession: (payload) => sendToBackground(MSG.HEARTBEAT_SESSION, payload),
        releaseSessionLock: (payload) => sendToBackground(MSG.RELEASE_SESSION_LOCK, payload),
        onUpdate: (snapshot) => {
          sendToBackground(MSG.EVT_EXEC_UPDATE, snapshot).catch(() => {});
        }
      };

      const executor = createAutoExecutor({
        adapter,
        bridge,
        badgeOverlay,
        sidePanelOpen: false
      });

      // 初始化同步侧边栏开关与配置状态
      let autoDetectRepliesOnChat = true;
      const initSnap = await sendToBackground(MSG.GET_STATE_SNAPSHOT);
      if (initSnap?.ok && initSnap.data) {
        if (typeof initSnap.data.sidePanel?.open === 'boolean') {
          executor.sidePanelOpen = initSnap.data.sidePanel.open;
        }
        if (initSnap.data.execConfig) {
          executor.execConfig = { ...executor.execConfig, ...initSnap.data.execConfig };
          autoDetectRepliesOnChat = initSnap.data.execConfig.autoDetectRepliesOnChat !== false;
        }
      }

      // ================== 聊天页只读 HR 回复节流扫描 ==================
      let chatScanTimer = null;
      let lastChatScanAt = 0;
      let lastReportedSignature = '';
      const CHAT_SCAN_THROTTLE_MS = 6000;

      async function runChatReplyScanIfNeeded(force = false) {
        if (!autoDetectRepliesOnChat) return;
        const page = adapter.detectPage();
        if (page.pageType !== PAGE_TYPES.CHAT || !page.loggedIn) return;
        if (document.visibilityState === 'hidden') return;

        const now = Date.now();
        if (!force && now - lastChatScanAt < CHAT_SCAN_THROTTLE_MS) return;
        lastChatScanAt = now;

        const scanned = adapter.scanChatRepliesReadOnly();
        const repliedOnly = scanned.filter((item) => item && item.hasHrReply === true);
        if (repliedOnly.length === 0) return;

        const sig = repliedOnly
          .map((it) => `${it.company}::${it.title}`)
          .sort()
          .join('|');
        if (sig === lastReportedSignature) return;
        lastReportedSignature = sig;

        await sendToBackground(MSG.SYNC_CHAT_REPLIES, { items: repliedOnly });
      }

      function syncChatPollingState() {
        const page = adapter.detectPage();
        const shouldWatchChat =
          autoDetectRepliesOnChat && page.pageType === PAGE_TYPES.CHAT && page.loggedIn;

        if (shouldWatchChat) {
          if (!chatScanTimer) {
            setTimeout(() => {
              runChatReplyScanIfNeeded(true).catch(() => {});
            }, 1200);
            chatScanTimer = setInterval(() => {
              runChatReplyScanIfNeeded(false).catch(() => {});
            }, CHAT_SCAN_THROTTLE_MS);
          }
        } else if (chatScanTimer) {
          clearInterval(chatScanTimer);
          chatScanTimer = null;
          lastReportedSignature = '';
        }
      }

      // ================== 生命周期与路由监听（规避 ISOLATED world pushState 失效） ==================
      let lastKnownUrl = window.location.href;

      function onUrlMaybeChanged() {
        const currentUrl = window.location.href;
        if (currentUrl !== lastKnownUrl) {
          lastKnownUrl = currentUrl;
          executor.handleUrlChange(currentUrl).catch(() => {});
          syncChatPollingState();
        }
      }

      function onVisibilityChange() {
        const visible = document.visibilityState !== 'hidden';
        executor.handleVisibilityChange(visible).catch(() => {});
        if (visible) {
          runChatReplyScanIfNeeded(false).catch(() => {});
        }
      }

      function onUserPointerDown(event) {
        executor.notifyUserInteraction(event).catch(() => {});
      }

      // 仅捕获来源于本扩展脚本（chrome-extension://）的未处理异常，不记录宿主站点自身报错
      let lastGlobalErrorAt = 0;
      function isOwnExtensionError(filename, stack) {
        const src = `${filename || ''}\n${stack || ''}`;
        return src.includes('chrome-extension://');
      }
      function onExtensionError(ev) {
        if (!isOwnExtensionError(ev?.filename, ev?.error?.stack)) return;
        const now = Date.now();
        if (now - lastGlobalErrorAt < 2000) return;
        lastGlobalErrorAt = now;
        reportBootstrapFailure('content_uncaught_error', ev.error || new Error(ev.message || '内容脚本异常'), {
          filename: String(ev?.filename || '').slice(0, 120),
          lineno: ev?.lineno || null
        });
      }
      function onExtensionRejection(ev) {
        const reason = ev?.reason;
        if (!isOwnExtensionError('', reason?.stack)) return;
        const now = Date.now();
        if (now - lastGlobalErrorAt < 2000) return;
        lastGlobalErrorAt = now;
        reportBootstrapFailure(
          'content_unhandled_rejection',
          reason instanceof Error ? reason : new Error(String(reason || '未处理的异步异常'))
        );
      }

      const urlPollTimer = setInterval(onUrlMaybeChanged, HARD_LIMITS.URL_POLL_INTERVAL_MS);
      document.addEventListener('visibilitychange', onVisibilityChange);
      document.addEventListener('pointerdown', onUserPointerDown, true);
      window.addEventListener('popstate', onUrlMaybeChanged);
      window.addEventListener('hashchange', onUrlMaybeChanged);
      window.addEventListener('error', onExtensionError);
      window.addEventListener('unhandledrejection', onExtensionRejection);

      // ================== 统一指令与事件路由 ==================
      async function handleContentMessage(message) {
        const type = message?.type;
        const payload = message?.payload && typeof message.payload === 'object' ? message.payload : {};

        switch (type) {
          case MSG.CMD_GET_PAGE_STATUS: {
            const spRes = await sendToBackground(MSG.GET_SIDEPANEL_STATUS);
            if (spRes?.ok && typeof spRes.data?.open === 'boolean') {
              executor.sidePanelOpen = spRes.data.open;
            }
            return ok(executor.getSnapshot());
          }

          case MSG.CMD_SCAN_PAGE:
            return await executor.scanCurrentPage();

          case MSG.CMD_START_EXEC:
            return await executor.start();

          case MSG.CMD_PAUSE_EXEC:
            return await executor.pause(payload.reason || '用户点击暂停执行');

          case MSG.CMD_RESUME_EXEC:
            return await executor.resume();

          case MSG.CMD_STOP_EXEC:
            return await executor.stop(payload.reason || '用户点击停止执行');

          case MSG.CMD_EMERGENCY_STOP:
            return await executor.emergencyStop(payload.reason || '收到紧急停止指令');

          case MSG.CMD_HIGHLIGHT_JOB:
            return executor.highlightJob(payload.jobKey, payload.cardIndex);

          case MSG.CMD_DISMISS_BLOCKER:
            return executor.dismissBlocker();

          case MSG.EVT_SIDEPANEL_STATE:
            await executor.handleSidePanelState({ open: Boolean(payload.open) });
            return ok({ handled: true });

          case MSG.EVT_CONFIG_UPDATED:
            if (payload.execConfig && typeof payload.execConfig.autoDetectRepliesOnChat === 'boolean') {
              autoDetectRepliesOnChat = payload.execConfig.autoDetectRepliesOnChat;
              syncChatPollingState();
            }
            await executor.handleConfigUpdated(payload);
            return ok({ handled: true });

          default:
            return null;
        }
      }

      const CONTENT_HANDLED_TYPES = new Set([
        MSG.CMD_GET_PAGE_STATUS,
        MSG.CMD_SCAN_PAGE,
        MSG.CMD_START_EXEC,
        MSG.CMD_PAUSE_EXEC,
        MSG.CMD_RESUME_EXEC,
        MSG.CMD_STOP_EXEC,
        MSG.CMD_EMERGENCY_STOP,
        MSG.CMD_HIGHLIGHT_JOB,
        MSG.CMD_DISMISS_BLOCKER,
        MSG.EVT_SIDEPANEL_STATE,
        MSG.EVT_CONFIG_UPDATED
      ]);

      function onRuntimeMessage(message, _sender, sendResponse) {
        if (!message?.type || !CONTENT_HANDLED_TYPES.has(message.type)) {
          return false;
        }
        handleContentMessage(message)
          .then((res) => {
            sendResponse(res || fail('内容脚本未处理该消息'));
          })
          .catch((err) => {
            reportBootstrapFailure('content_message_error', err, { msgType: message?.type || null });
            sendResponse(fail(err?.message || '内容脚本处理异常'));
          });
        return true;
      }

      chrome.runtime.onMessage.addListener(onRuntimeMessage);

      // 页面卸载时零泄漏清理（释放锁、停定时器、摘监听器、清角标）
      let cleanedUp = false;
      function cleanup() {
        if (cleanedUp) return;
        cleanedUp = true;

        clearInterval(urlPollTimer);
        if (chatScanTimer) {
          clearInterval(chatScanTimer);
          chatScanTimer = null;
        }
        document.removeEventListener('visibilitychange', onVisibilityChange);
        document.removeEventListener('pointerdown', onUserPointerDown, true);
        window.removeEventListener('popstate', onUrlMaybeChanged);
        window.removeEventListener('hashchange', onUrlMaybeChanged);
        window.removeEventListener('error', onExtensionError);
        window.removeEventListener('unhandledrejection', onExtensionRejection);
        try {
          chrome.runtime.onMessage.removeListener(onRuntimeMessage);
        } catch {
          // 忽略上下文已销毁错误
        }

        if (executor.isActive()) {
          executor.stop('页面即将卸载，自动释放执行锁').catch(() => {});
        }
        executor.destroy();
        window.__BJA_CONTENT_MOUNTED__ = false;
      }

      window.addEventListener('pagehide', cleanup);

      // 初始检查聊天页回复同步
      syncChatPollingState();
    } catch (err) {
      reportBootstrapFailure('content_bootstrap_error', err);
      window.__BJA_CONTENT_MOUNTED__ = false;
    }
  })();
})();
