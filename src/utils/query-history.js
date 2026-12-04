/**
 * 查询历史管理器 - 记录搜索词与书签的关联，用于优化搜索排序
 */
(function (window) {
    'use strict';

    var STORAGE_KEY = 'queryHistory';
    var MAX_DAYS_TO_KEEP = 90;  // 保留90天内的记录
    var MAX_BOOKMARKS_PER_QUERY = 20;  // 每个搜索词最多关联20个书签
    var MAX_QUERIES = 500;  // 最多保留500个搜索词，避免存储无限增长
    var LOCAL_OP_TTL_MS = 10000;
    var MAX_RECONCILE_RETRIES = 3;
    var inMemoryHistory = null;
    var latestStorageSnapshot = null;
    var recentLocalOps = [];
    var writeChain = Promise.resolve();

    function clonePlainHistory(raw) {
        var out = {};
        if (!raw || typeof raw !== 'object') return out;
        var queries = Object.keys(raw);
        for (var i = 0; i < queries.length; i++) {
            var q = queries[i];
            var entry = raw[q];
            if (!entry || typeof entry !== 'object') continue;
            var clonedEntry = {};
            var ids = Object.keys(entry);
            for (var j = 0; j < ids.length; j++) {
                var id = ids[j];
                var rec = entry[id];
                if (!rec || typeof rec !== 'object') continue;
                clonedEntry[id] = {
                    count: Number(rec.count) || 0,
                    lastUsed: Number(rec.lastUsed) || 0
                };
            }
            out[q] = clonedEntry;
        }
        return out;
    }

    function mergeHistories(base, incoming) {
        var merged = clonePlainHistory(base);
        if (!incoming || typeof incoming !== 'object') return merged;
        var queries = Object.keys(incoming);
        for (var i = 0; i < queries.length; i++) {
            var q = queries[i];
            var entry = incoming[q];
            if (!entry || typeof entry !== 'object') continue;
            if (!merged[q]) merged[q] = {};
            var ids = Object.keys(entry);
            for (var j = 0; j < ids.length; j++) {
                var id = ids[j];
                var rec = entry[id];
                if (!rec || typeof rec !== 'object') continue;
                var inCount = Number(rec.count) || 0;
                var inLastUsed = Number(rec.lastUsed) || 0;
                if (!merged[q][id]) {
                    merged[q][id] = { count: inCount, lastUsed: inLastUsed };
                } else {
                    merged[q][id] = {
                        count: Math.max(merged[q][id].count, inCount),
                        lastUsed: Math.max(merged[q][id].lastUsed, inLastUsed)
                    };
                }
            }
        }
        return merged;
    }

    function pruneExpiredLocalOps() {
        var now = Date.now();
        var kept = [];
        for (var i = 0; i < recentLocalOps.length; i++) {
            if (now - recentLocalOps[i].createdAt <= LOCAL_OP_TTL_MS) {
                kept.push(recentLocalOps[i]);
            }
        }
        recentLocalOps = kept;
    }

    function readHistoryFromStorage() {
        return new Promise(function (resolve) {
            if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                resolve(inMemoryHistory ? clonePlainHistory(inMemoryHistory) : {});
                return;
            }
            chrome.storage.local.get([STORAGE_KEY], function (result) {
                if (chrome.runtime && chrome.runtime.lastError) {
                    resolve(inMemoryHistory ? clonePlainHistory(inMemoryHistory) : {});
                    return;
                }
                resolve(clonePlainHistory(result && result[STORAGE_KEY]));
            });
        });
    }

    /**
     * 加载历史数据
     * @returns {Promise} 返回历史数据对象
     */
    function loadHistory() {
        if (inMemoryHistory !== null) {
            return Promise.resolve(inMemoryHistory);
        }
        return readHistoryFromStorage().then(function (loaded) {
            inMemoryHistory = latestStorageSnapshot ? mergeHistories(loaded, latestStorageSnapshot) : loaded;
            return inMemoryHistory;
        });
    }

    /**
     * 保存历史数据
     * @returns {Promise}
     */
    function saveHistory(historyToSave) {
        var payload = historyToSave || inMemoryHistory || {};
        inMemoryHistory = payload;
        latestStorageSnapshot = clonePlainHistory(payload);
        return new Promise(function (resolve) {
            if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                resolve();
                return;
            }
            var data = {};
            data[STORAGE_KEY] = payload;
            chrome.storage.local.set(data, function () {
                resolve();
            });
        });
    }

    /**
     * 规范化搜索词（小写、去除多余空格）
     * @param {string} query - 搜索词
     * @returns {string} 规范化后的搜索词
     */
    function normalizeQuery(query) {
        if (!query) return '';
        return query.toLowerCase().trim().replace(/\s+/g, ' ');
    }

    /**
     * 限制总查询词数量，按最近使用时间淘汰最旧词条
     */
    function pruneExcessQueries(historyObj) {
        var queries = Object.keys(historyObj);
        if (queries.length <= MAX_QUERIES) return;

        var scored = [];
        for (var i = 0; i < queries.length; i++) {
            var q = queries[i];
            var entry = historyObj[q];
            var maxLastUsed = 0;
            if (entry && typeof entry === 'object') {
                var ids = Object.keys(entry);
                for (var j = 0; j < ids.length; j++) {
                    var t = Number(entry[ids[j]] && entry[ids[j]].lastUsed) || 0;
                    if (t > maxLastUsed) maxLastUsed = t;
                }
            }
            scored.push({ query: q, lastUsed: maxLastUsed });
        }

        scored.sort(function (a, b) {
            return b.lastUsed - a.lastUsed;
        });

        for (var k = MAX_QUERIES; k < scored.length; k++) {
            delete historyObj[scored[k].query];
        }
    }

    function recordClickViaBackground(normalizedQuery, bookmarkId) {
        return new Promise(function (resolve) {
            if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
                resolve(false);
                return;
            }
            try {
                chrome.runtime.sendMessage({
                    action: 'recordQueryClick',
                    query: normalizedQuery,
                    bookmarkId: bookmarkId
                }, function (response) {
                    if (chrome.runtime.lastError || !response || !response.success) {
                        resolve(false);
                        return;
                    }
                    if (response.history && typeof response.history === 'object') {
                        inMemoryHistory = clonePlainHistory(response.history);
                        latestStorageSnapshot = clonePlainHistory(response.history);
                    }
                    resolve(true);
                });
            } catch (e) {
                resolve(false);
            }
        });
    }

    function reconcileClobberedOps(clobberedOps) {
        if (!clobberedOps || clobberedOps.length === 0) return;

        var task = writeChain.then(function () {
            return readHistoryFromStorage().then(function (currentStorage) {
                var merged = latestStorageSnapshot
                    ? mergeHistories(currentStorage, latestStorageSnapshot)
                    : currentStorage;
                var changed = false;

                for (var i = 0; i < clobberedOps.length; i++) {
                    var op = clobberedOps[i];
                    if (!merged[op.query]) merged[op.query] = {};
                    var existing = merged[op.query][op.bookmarkId];
                    if (!existing || existing.lastUsed < op.lastUsed) {
                        merged[op.query][op.bookmarkId] = {
                            count: existing ? Math.max(existing.count + 1, op.expectedCount) : op.expectedCount,
                            lastUsed: existing ? Math.max(existing.lastUsed, op.lastUsed) : op.lastUsed
                        };
                        changed = true;
                    }
                }

                if (!changed) return;

                inMemoryHistory = merged;
                for (var j = 0; j < clobberedOps.length; j++) {
                    cleanupQueryEntry(clobberedOps[j].query);
                }
                pruneExcessQueries(inMemoryHistory);
                return saveHistory(inMemoryHistory);
            });
        });

        writeChain = task.catch(function () { });
    }

    /**
     * 记录搜索词与书签的关联
     * 优先走后台 Service Worker 单队列串行写入；降级直写 chrome.storage.local 时结合 onChanged 合并与冲突补偿
     * @param {string} query - 搜索词
     * @param {string} bookmarkId - 书签ID
     * @returns {Promise}
     */
    function recordClick(query, bookmarkId) {
        var normalizedQuery = normalizeQuery(query);
        if (!normalizedQuery || !bookmarkId) {
            return Promise.resolve();
        }

        return recordClickViaBackground(normalizedQuery, bookmarkId).then(function (handledByBackground) {
            if (handledByBackground) {
                return;
            }

            var task = writeChain.then(function () {
                return readHistoryFromStorage().then(function (storageHistory) {
                    // 若在 get 期间收到其他标签页的 onChanged 更新，先合并避免覆盖
                    var latestHistory = latestStorageSnapshot
                        ? mergeHistories(storageHistory, latestStorageSnapshot)
                        : storageHistory;

                    if (!latestHistory[normalizedQuery]) {
                        latestHistory[normalizedQuery] = {};
                    }

                    var queryEntry = latestHistory[normalizedQuery];
                    var prevLastUsed = queryEntry[bookmarkId] ? (Number(queryEntry[bookmarkId].lastUsed) || 0) : 0;
                    var now = Math.max(Date.now(), prevLastUsed + 1);

                    // 更新或创建书签记录
                    if (queryEntry[bookmarkId]) {
                        queryEntry[bookmarkId].count += 1;
                        queryEntry[bookmarkId].lastUsed = now;
                    } else {
                        queryEntry[bookmarkId] = {
                            count: 1,
                            lastUsed: now
                        };
                    }

                    pruneExpiredLocalOps();
                    recentLocalOps.push({
                        query: normalizedQuery,
                        bookmarkId: bookmarkId,
                        lastUsed: now,
                        expectedCount: queryEntry[bookmarkId].count,
                        retries: 0,
                        createdAt: Date.now()
                    });

                    // 清理过期记录并限制单查询及总查询数
                    inMemoryHistory = latestHistory;
                    cleanupQueryEntry(normalizedQuery);
                    pruneExcessQueries(inMemoryHistory);

                    return saveHistory(inMemoryHistory);
                });
            });

            writeChain = task.catch(function () { });
            return task;
        });
    }

    /**
     * 清理单个搜索词的过期记录，并限制数量
     * @param {string} query - 搜索词
     */
    function cleanupQueryEntry(query) {
        var queryEntry = inMemoryHistory[query];
        if (!queryEntry) return;

        var now = Date.now();
        var maxAge = MAX_DAYS_TO_KEEP * 24 * 60 * 60 * 1000;

        // 删除过期记录
        for (var bookmarkId in queryEntry) {
            if (queryEntry.hasOwnProperty(bookmarkId)) {
                if (now - queryEntry[bookmarkId].lastUsed > maxAge) {
                    delete queryEntry[bookmarkId];
                }
            }
        }

        // 限制数量：保留最近使用的
        var entries = [];
        for (var id in queryEntry) {
            if (queryEntry.hasOwnProperty(id)) {
                entries.push({ id: id, data: queryEntry[id] });
            }
        }

        if (entries.length > MAX_BOOKMARKS_PER_QUERY) {
            // 按最后使用时间排序
            entries.sort(function (a, b) {
                return b.data.lastUsed - a.data.lastUsed;
            });

            // 只保留前N个
            inMemoryHistory[query] = {};
            for (var i = 0; i < MAX_BOOKMARKS_PER_QUERY; i++) {
                inMemoryHistory[query][entries[i].id] = entries[i].data;
            }
        }
    }

    /**
     * 计算历史加成分数
     * @param {string} query - 搜索词
     * @param {string} bookmarkId - 书签ID
     * @returns {Promise<number>} 加成分数 (0-1.0)
     */
    function getBoostScore(query, bookmarkId) {
        var normalizedQuery = normalizeQuery(query);
        if (!normalizedQuery || !bookmarkId) {
            return Promise.resolve(0);
        }

        return loadHistory().then(function () {
            var queryEntry = inMemoryHistory[normalizedQuery];
            if (!queryEntry || !queryEntry[bookmarkId]) {
                return 0;
            }

            var record = queryEntry[bookmarkId];
            var count = record.count;
            var daysSinceLastUse = (Date.now() - record.lastUsed) / (1000 * 60 * 60 * 24);

            // 点击次数加成（对数增长，权重提高）
            // 1次=0.15, 2次=0.23, 3次=0.30, 5次=0.35, 10次=0.52
            var countBoost = Math.log10(count + 1) * 0.5;

            // 时间衰减（越久远衰减越多）
            // 1天内=1.0, 7天=0.79, 30天=0.37, 90天=0.05
            var timeDecay = Math.exp(-daysSinceLastUse / 30);

            // 综合分数，最高1.0分（提高历史权重）
            return Math.min(countBoost * timeDecay, 1.0);
        });
    }

    /**
     * 批量获取历史加成分数（用于搜索结果排序）
     * @param {string} query - 搜索词
     * @param {Array<string>} bookmarkIds - 书签ID数组
     * @returns {Promise<Object>} 书签ID到加成分数的映射
     */
    function getBatchBoostScores(query, bookmarkIds) {
        var normalizedQuery = normalizeQuery(query);
        if (!normalizedQuery || !bookmarkIds || bookmarkIds.length === 0) {
            return Promise.resolve({});
        }

        return loadHistory().then(function () {
            var queryEntry = inMemoryHistory[normalizedQuery];
            var scores = {};

            if (!queryEntry) {
                return scores;
            }

            var now = Date.now();
            for (var i = 0; i < bookmarkIds.length; i++) {
                var bookmarkId = bookmarkIds[i];
                var record = queryEntry[bookmarkId];

                if (record) {
                    var count = record.count;
                    var daysSinceLastUse = (now - record.lastUsed) / (1000 * 60 * 60 * 24);
                    var countBoost = Math.log10(count + 1) * 0.5;
                    var timeDecay = Math.exp(-daysSinceLastUse / 30);
                    scores[bookmarkId] = Math.min(countBoost * timeDecay, 1.0);
                }
            }

            return scores;
        });
    }

    /**
     * 清除所有历史数据
     * @returns {Promise}
     */
    function clearHistory() {
        recentLocalOps = [];
        latestStorageSnapshot = {};
        inMemoryHistory = {};
        return saveHistory({});
    }

    /**
     * 获取统计信息（用于调试）
     * @returns {Promise<Object>}
     */
    function getStats() {
        return loadHistory().then(function () {
            var queryCount = Object.keys(inMemoryHistory).length;
            var totalRecords = 0;

            for (var query in inMemoryHistory) {
                if (inMemoryHistory.hasOwnProperty(query)) {
                    totalRecords += Object.keys(inMemoryHistory[query]).length;
                }
            }

            return {
                queryCount: queryCount,
                totalRecords: totalRecords,
                estimatedSize: JSON.stringify(inMemoryHistory).length
            };
        });
    }

    /**
     * 强制重新从 storage 加载历史（用于导入数据后刷新内存缓存）
     * @returns {Promise} 返回历史数据对象
     */
    function reloadHistory() {
        recentLocalOps = [];
        latestStorageSnapshot = null;
        inMemoryHistory = null;
        return loadHistory();
    }

    // 监听 chrome.storage.onChanged，跨标签页实时同步并自动补偿并发写覆盖
    try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
            chrome.storage.onChanged.addListener(function (changes, areaName) {
                try {
                    if (areaName !== 'local') return;
                    if (!changes || !changes[STORAGE_KEY]) return;
                    var nextHistory = clonePlainHistory(changes[STORAGE_KEY].newValue);
                    latestStorageSnapshot = nextHistory;
                    inMemoryHistory = nextHistory;

                    pruneExpiredLocalOps();
                    var clobbered = [];
                    for (var i = 0; i < recentLocalOps.length; i++) {
                        var op = recentLocalOps[i];
                        if (op.retries >= MAX_RECONCILE_RETRIES) continue;
                        var cur = nextHistory[op.query] && nextHistory[op.query][op.bookmarkId];
                        if (!cur || cur.lastUsed < op.lastUsed) {
                            op.retries += 1;
                            clobbered.push(op);
                        }
                    }
                    if (clobbered.length > 0) {
                        reconcileClobberedOps(clobbered);
                    }
                } catch (e) { }
            });
        }
    } catch (e) { }

    // 导出到全局
    window.SMART_BOOKMARK_QUERY_HISTORY = {
        recordClick: recordClick,
        getBoostScore: getBoostScore,
        getBatchBoostScores: getBatchBoostScores,
        clearHistory: clearHistory,
        getStats: getStats,
        reloadHistory: reloadHistory
    };

})(window);
