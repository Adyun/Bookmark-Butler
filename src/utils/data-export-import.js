// Data Export/Import Manager for Smart Bookmark Extension
// 负责用户数据的导出与导入（标签、置顶、搜索历史）

(function () {
    'use strict';

    // 导出格式版本号 (v2 支持跨设备语义映射)
    var FORMAT_VERSION = 2;
    var MAX_TAGS_PER_ITEM = 20;
    var MAX_TAG_LENGTH = 24;

    // 需要导出/导入的 chrome.storage.local key 列表
    var EXPORT_KEYS = [
        'smart_bookmark_tags_v1',
        'smart_bookmark_tag_filter_stats_v1',
        'smart_bookmark_pins_v1',
        'queryHistory'
    ];

    /**
     * 规范化 URL（去除多余空格、协议/主机名转小写、去除末尾斜杠）
     * @param {string} url
     * @returns {string}
     */
    function normalizeUrl(url) {
        if (!url || typeof url !== 'string') return '';
        var u = url.trim();
        try {
            var parsed = new URL(u);
            var protocol = parsed.protocol.toLowerCase();
            var host = parsed.host.toLowerCase();
            var pathname = parsed.pathname.replace(/\/+$/, '');
            var search = parsed.search || '';
            var hash = parsed.hash || '';
            return protocol + '//' + host + pathname + search + hash;
        } catch (e) {
            return u.replace(/\/+$/, '').toLowerCase();
        }
    }

    /**
     * 规范化根文件夹名称（解决 Edge / Chrome 以及中英双语下根目录名称不一致问题）
     * @param {string} name
     * @returns {string}
     */
    function normalizeRootFolderName(name) {
        if (!name || typeof name !== 'string') return '';
        var trimmed = name.trim();
        var lower = trimmed.toLowerCase();
        if (lower === 'bookmarks bar' || lower === 'bookmark bar' ||
            lower === 'favorites bar' || lower === 'favorite bar' ||
            lower === '书签栏' || lower === '收藏夹栏' || lower === '我的最爱栏' ||
            lower === '書籤列' || lower === '我的最愛列' ||
            lower === 'bookmarks' || lower === 'favorites') {
            return '~bar';
        }
        if (lower === 'other bookmarks' || lower === 'other favorites' ||
            lower === '其他书签' || lower === '其他收藏夹' || lower === '其他我的最爱' ||
            lower === '其他書籤' || lower === '其他我的最愛') {
            return '~other';
        }
        if (lower === 'mobile bookmarks' || lower === 'mobile favorites' ||
            lower === '移动设备书签' || lower === '移动收藏夹' || lower === '移动设备收藏夹' ||
            lower === '行動書籤' || lower === '行動裝置我的最愛') {
            return '~mobile';
        }
        return trimmed;
    }

    /**
     * 获取文件夹的规范化完整层级路径
     * @param {string} folderId
     * @param {Map} folderMap
     * @returns {Array<string>}
     */
    function getNormalizedFolderPath(folderId, folderMap) {
        var segments = [];
        var currentId = folderId;
        var depth = 0;
        while (currentId && currentId !== '0' && depth < 20) {
            var folder = folderMap.get(currentId);
            if (!folder) break;
            var title = (folder.title || '').trim();
            if (title) {
                segments.unshift(title);
            }
            currentId = folder.parentId;
            depth++;
        }
        if (segments.length > 0) {
            segments[0] = normalizeRootFolderName(segments[0]);
        }
        return segments;
    }

    /**
     * 通过 background 消息读取书签/文件夹列表
     * @param {string} action
     * @param {string} listKey
     * @returns {Promise<Array>}
     */
    function sendMessageForList(action, listKey) {
        return new Promise(function (resolve, reject) {
            if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
                reject(new Error('Chrome runtime not available'));
                return;
            }
            chrome.runtime.sendMessage({ action: action }, function (resp) {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                if (resp && resp.error) {
                    reject(new Error(resp.error));
                    return;
                }
                if (resp && Array.isArray(resp[listKey])) {
                    resolve(resp[listKey]);
                    return;
                }
                reject(new Error('Invalid ' + listKey + ' response'));
            });
        });
    }

    /**
     * 异步获取当前浏览器的所有文件夹与书签（绕过缓存以获取最新同步树）
     * @returns {Promise<{folders: Array, bookmarks: Array}>}
     */
    function fetchBookmarksAndFolders() {
        var folderPromise = (window.SMART_BOOKMARK_API && typeof window.SMART_BOOKMARK_API.getAllFolders === 'function')
            ? window.SMART_BOOKMARK_API.getAllFolders({ bypassCache: true })
            : sendMessageForList('getBookmarks', 'folders');

        var bookmarkPromise = (window.SMART_BOOKMARK_API && typeof window.SMART_BOOKMARK_API.getAllBookmarks === 'function')
            ? window.SMART_BOOKMARK_API.getAllBookmarks({ bypassCache: true })
            : sendMessageForList('getAllBookmarks', 'bookmarks');

        return Promise.all([folderPromise, bookmarkPromise]).then(function (results) {
            var folders = results[0] || [];
            var bookmarks = results[1] || [];
            if (!Array.isArray(folders) || folders.length === 0) {
                throw new Error('Bookmark folder tree is empty or unavailable');
            }
            if (!Array.isArray(bookmarks)) {
                throw new Error('Bookmark list is unavailable');
            }
            return {
                folders: folders,
                bookmarks: bookmarks
            };
        });
    }

    function sanitizeTagList(tagList) {
        if (!Array.isArray(tagList)) return [];
        var seen = {};
        var clean = [];
        for (var i = 0; i < tagList.length; i++) {
            if (typeof tagList[i] !== 'string') continue;
            var tag = tagList[i].trim();
            if (!tag) continue;
            if (tag.length > MAX_TAG_LENGTH) tag = tag.substring(0, MAX_TAG_LENGTH);
            var key = tag.toLowerCase();
            if (seen[key]) continue;
            seen[key] = true;
            clean.push(tag);
            if (clean.length >= MAX_TAGS_PER_ITEM) break;
        }
        return clean;
    }

    function mergeTagLists(left, right) {
        return sanitizeTagList((left || []).concat(right || []));
    }

    function mergeQueryRecords(left, right) {
        var a = left || {};
        var b = right || {};
        return {
            count: (Number(a.count) || 0) + (Number(b.count) || 0),
            lastUsed: Math.max(Number(a.lastUsed) || 0, Number(b.lastUsed) || 0)
        };
    }

    /**
     * 为导出的 tags、pins、queryHistory 构建语义实体索引（URL、标题与层级路径）
     * @param {Object} data
     * @param {Array} folders
     * @param {Array} bookmarks
     * @returns {Object}
     */
    function buildExportEntities(data, folders, bookmarks) {
        var folderMap = new Map();
        for (var i = 0; i < (folders || []).length; i++) {
            var f = folders[i];
            if (f && f.id) folderMap.set(f.id, f);
        }
        var bookmarkMap = new Map();
        for (var j = 0; j < (bookmarks || []).length; j++) {
            var b = bookmarks[j];
            if (b && b.id) bookmarkMap.set(b.id, b);
        }

        var neededBookmarkIds = {};
        var neededFolderIds = {};

        if (data.tags) {
            if (data.tags.bookmarks) {
                var bmTagKeys = Object.keys(data.tags.bookmarks);
                for (var t1 = 0; t1 < bmTagKeys.length; t1++) neededBookmarkIds[bmTagKeys[t1]] = true;
            }
            if (data.tags.folders) {
                var fdTagKeys = Object.keys(data.tags.folders);
                for (var t2 = 0; t2 < fdTagKeys.length; t2++) neededFolderIds[fdTagKeys[t2]] = true;
            }
        }
        if (data.pins) {
            if (data.pins.bookmarks) {
                var bmPinKeys = Object.keys(data.pins.bookmarks);
                for (var p1 = 0; p1 < bmPinKeys.length; p1++) neededBookmarkIds[bmPinKeys[p1]] = true;
            }
            if (data.pins.folders) {
                var fdPinKeys = Object.keys(data.pins.folders);
                for (var p2 = 0; p2 < fdPinKeys.length; p2++) neededFolderIds[fdPinKeys[p2]] = true;
            }
        }
        if (data.queryHistory && typeof data.queryHistory === 'object') {
            for (var q in data.queryHistory) {
                var qEntry = data.queryHistory[q];
                if (qEntry && typeof qEntry === 'object') {
                    var qBmKeys = Object.keys(qEntry);
                    for (var qk = 0; qk < qBmKeys.length; qk++) neededBookmarkIds[qBmKeys[qk]] = true;
                }
            }
        }

        var entities = {
            bookmarks: {},
            folders: {}
        };

        var allBmIds = Object.keys(neededBookmarkIds);
        for (var bi = 0; bi < allBmIds.length; bi++) {
            var bId = allBmIds[bi];
            var bm = bookmarkMap.get(bId);
            if (bm) {
                entities.bookmarks[bId] = {
                    url: bm.url || '',
                    title: bm.title || '',
                    folderPath: bm.parentId ? getNormalizedFolderPath(bm.parentId, folderMap) : []
                };
            }
        }

        var allFdIds = Object.keys(neededFolderIds);
        for (var fi = 0; fi < allFdIds.length; fi++) {
            var fdId = allFdIds[fi];
            var fd = folderMap.get(fdId);
            if (fd) {
                entities.folders[fdId] = {
                    title: fd.title || '',
                    path: getNormalizedFolderPath(fdId, folderMap)
                };
            }
        }

        return entities;
    }

    // 保留路径分段边界，避免名称中的分隔符与真实层级冲突。
    function folderPathKey(segments) {
        return Array.isArray(segments) && segments.length > 0 ? JSON.stringify(segments) : '';
    }

    /**
     * 跨设备导入智能映射：通过 URL 与文件夹路径将旧 ID 对齐到本机真实 ID
     * @param {Object} parsed
     * @param {Array} localFolders
     * @param {Array} localBookmarks
     * @returns {Object}
     */
    function remapImportData(parsed, localFolders, localBookmarks) {
        if (!parsed || !parsed.entities) {
            return null;
        }

        var localFolderMap = new Map();
        for (var i = 0; i < (localFolders || []).length; i++) {
            var f = localFolders[i];
            if (f && f.id) localFolderMap.set(f.id, f);
        }

        // 构建目标电脑文件夹路径与标题索引
        var folderByPath = new Map();
        var folderByTitle = new Map();
        for (var i2 = 0; i2 < (localFolders || []).length; i2++) {
            var fd = localFolders[i2];
            if (!fd || !fd.id) continue;
            var pathStr = folderPathKey(getNormalizedFolderPath(fd.id, localFolderMap));
            if (pathStr) {
                if (!folderByPath.has(pathStr)) folderByPath.set(pathStr, []);
                folderByPath.get(pathStr).push(fd.id);
            }
            var titleLower = (fd.title || '').trim().toLowerCase();
            if (titleLower) {
                if (!folderByTitle.has(titleLower)) folderByTitle.set(titleLower, []);
                folderByTitle.get(titleLower).push(fd.id);
            }
        }

        // 构建目标电脑书签精确 URL 与规范化 URL 索引
        var bookmarkByExactUrl = new Map();
        var bookmarkByNormUrl = new Map();
        for (var j = 0; j < (localBookmarks || []).length; j++) {
            var bm = localBookmarks[j];
            if (!bm || !bm.id || !bm.url) continue;
            var rawUrl = bm.url.trim();
            var nUrl = normalizeUrl(rawUrl);

            if (!bookmarkByExactUrl.has(rawUrl)) bookmarkByExactUrl.set(rawUrl, []);
            bookmarkByExactUrl.get(rawUrl).push(bm);

            if (nUrl) {
                if (!bookmarkByNormUrl.has(nUrl)) bookmarkByNormUrl.set(nUrl, []);
                bookmarkByNormUrl.get(nUrl).push(bm);
            }
        }

        // 映射文件夹
        var folderIdMap = new Map();
        var backupFolders = parsed.entities.folders || {};
        for (var oldFId in backupFolders) {
            var fEntity = backupFolders[oldFId];
            if (!fEntity) continue;
            var expectedPathStr = folderPathKey(fEntity.path);
            var mappedFId = null;

            if (expectedPathStr && folderByPath.has(expectedPathStr)) {
                var pathFolders = folderByPath.get(expectedPathStr);
                if (pathFolders.length === 1) mappedFId = pathFolders[0];
            } else if (fEntity.title) {
                var candidatesF = folderByTitle.get(fEntity.title.trim().toLowerCase()) || [];
                if (candidatesF.length === 1) {
                    mappedFId = candidatesF[0];
                }
            }

            if (mappedFId) {
                folderIdMap.set(oldFId, mappedFId);
            }
        }

        // 映射书签
        var bookmarkIdMap = new Map();
        var backupBookmarks = parsed.entities.bookmarks || {};
        for (var oldBId in backupBookmarks) {
            var bEntity = backupBookmarks[oldBId];
            if (!bEntity || !bEntity.url) continue;

            var candidatesB = bookmarkByExactUrl.get(bEntity.url.trim()) ||
                             bookmarkByNormUrl.get(normalizeUrl(bEntity.url)) || [];

            var mappedBId = null;
            if (candidatesB.length === 1) {
                mappedBId = candidatesB[0].id;
            } else if (candidatesB.length > 1) {
                // 先收集路径匹配项；同目录有多个候选时仍需按标题消歧。
                var expectedFolderStr = folderPathKey(bEntity.folderPath);
                var pathHits = [];
                for (var c = 0; c < candidatesB.length; c++) {
                    var cand = candidatesB[c];
                    var candFolderStr = cand.parentId ? folderPathKey(getNormalizedFolderPath(cand.parentId, localFolderMap)) : '';
                    if (expectedFolderStr && candFolderStr === expectedFolderStr) {
                        pathHits.push(cand);
                    }
                }
                var narrowedCandidates = pathHits.length > 0 ? pathHits : candidatesB;
                if (narrowedCandidates.length === 1) {
                    mappedBId = narrowedCandidates[0].id;
                } else {
                    var entityTitle = (bEntity.title || '').trim().toLowerCase();
                    var titleHits = [];
                    for (var c2 = 0; c2 < narrowedCandidates.length; c2++) {
                        if ((narrowedCandidates[c2].title || '').trim().toLowerCase() === entityTitle) {
                            titleHits.push(narrowedCandidates[c2].id);
                        }
                    }
                    if (titleHits.length === 1) {
                        mappedBId = titleHits[0];
                    }
                }
            }

            if (mappedBId) {
                bookmarkIdMap.set(oldBId, mappedBId);
            }
        }

        // 转换数据为本机 ID
        var rawData = parsed.data || {};
        var remappedData = {
            tags: { bookmarks: {}, folders: {} },
            tagFilterStats: rawData.tagFilterStats || {},
            pins: { bookmarks: {}, folders: {} },
            queryHistory: {}
        };

        var matchedBmTags = 0;
        var matchedFdTags = 0;
        if (rawData.tags) {
            if (rawData.tags.bookmarks) {
                for (var oldBmId in rawData.tags.bookmarks) {
                    var newBmId = bookmarkIdMap.get(oldBmId);
                    if (newBmId) {
                        remappedData.tags.bookmarks[newBmId] = mergeTagLists(
                            remappedData.tags.bookmarks[newBmId],
                            rawData.tags.bookmarks[oldBmId]
                        );
                        matchedBmTags++;
                    }
                }
            }
            if (rawData.tags.folders) {
                for (var oldFolderId in rawData.tags.folders) {
                    var newFolderId = folderIdMap.get(oldFolderId);
                    if (newFolderId) {
                        remappedData.tags.folders[newFolderId] = mergeTagLists(
                            remappedData.tags.folders[newFolderId],
                            rawData.tags.folders[oldFolderId]
                        );
                        matchedFdTags++;
                    }
                }
            }
        }

        var matchedPins = 0;
        if (rawData.pins) {
            if (rawData.pins.bookmarks) {
                for (var oldPinBmId in rawData.pins.bookmarks) {
                    var newPinBmId = bookmarkIdMap.get(oldPinBmId);
                    if (newPinBmId) {
                        var incomingPin = rawData.pins.bookmarks[oldPinBmId];
                        var existingPin = remappedData.pins.bookmarks[newPinBmId];
                        remappedData.pins.bookmarks[newPinBmId] = typeof existingPin === 'number'
                            ? Math.max(existingPin, incomingPin)
                            : incomingPin;
                        matchedPins++;
                    }
                }
            }
            if (rawData.pins.folders) {
                for (var oldPinFId in rawData.pins.folders) {
                    var newPinFId = folderIdMap.get(oldPinFId);
                    if (newPinFId) {
                        var incomingFolderPin = rawData.pins.folders[oldPinFId];
                        var existingFolderPin = remappedData.pins.folders[newPinFId];
                        remappedData.pins.folders[newPinFId] = typeof existingFolderPin === 'number'
                            ? Math.max(existingFolderPin, incomingFolderPin)
                            : incomingFolderPin;
                        matchedPins++;
                    }
                }
            }
        }

        var matchedQueries = 0;
        if (rawData.queryHistory && typeof rawData.queryHistory === 'object') {
            for (var q in rawData.queryHistory) {
                var qEntry = rawData.queryHistory[q];
                if (!qEntry || typeof qEntry !== 'object') continue;
                var remappedQ = {};
                var hasAny = false;
                for (var oldQueryBmId in qEntry) {
                    var newQueryBmId = bookmarkIdMap.get(oldQueryBmId);
                    if (newQueryBmId) {
                        remappedQ[newQueryBmId] = remappedQ[newQueryBmId]
                            ? mergeQueryRecords(remappedQ[newQueryBmId], qEntry[oldQueryBmId])
                            : qEntry[oldQueryBmId];
                        hasAny = true;
                    }
                }
                if (hasAny) {
                    remappedData.queryHistory[q] = remappedQ;
                    matchedQueries++;
                }
            }
        }

        return {
            remappedData: remappedData,
            stats: {
                matchedBookmarks: bookmarkIdMap.size,
                totalBookmarksInEntities: Object.keys(backupBookmarks).length,
                unmatchedBookmarks: Object.keys(backupBookmarks).length - bookmarkIdMap.size,
                matchedFolders: folderIdMap.size,
                totalFoldersInEntities: Object.keys(backupFolders).length,
                unmatchedFolders: Object.keys(backupFolders).length - folderIdMap.size,
                matchedBmTags: matchedBmTags,
                matchedFdTags: matchedFdTags,
                matchedPins: matchedPins,
                matchedQueries: matchedQueries
            }
        };
    }

    /**
     * 获取当前日期的 YYYY-MM-DD 格式字符串
     * @returns {string}
     */
    function getDateString() {
        var d = new Date();
        var year = d.getFullYear();
        var month = ('0' + (d.getMonth() + 1)).slice(-2);
        var day = ('0' + d.getDate()).slice(-2);
        return year + '-' + month + '-' + day;
    }

    /**
     * 导出数据
     * @returns {Promise<{success: boolean, message: string}>}
     */
    function exportData() {
        return new Promise(function (resolve) {
            try {
                if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                    resolve({ success: false, message: 'Chrome storage API not available' });
                    return;
                }

                chrome.storage.local.get(EXPORT_KEYS, function (result) {
                    try {
                        var rawData = {
                            tags: result['smart_bookmark_tags_v1'] || null,
                            tagFilterStats: result['smart_bookmark_tag_filter_stats_v1'] || null,
                            pins: result['smart_bookmark_pins_v1'] || null,
                            queryHistory: result['queryHistory'] || null
                        };

                        fetchBookmarksAndFolders().then(function (treeData) {
                            try {
                                var entities = buildExportEntities(rawData, treeData.folders, treeData.bookmarks);

                                var exportObj = {
                                    version: FORMAT_VERSION,
                                    extensionVersion: chrome.runtime && chrome.runtime.getManifest
                                        ? chrome.runtime.getManifest().version
                                        : '1.0.2',
                                    exportedAt: new Date().toISOString(),
                                    data: rawData,
                                    entities: entities
                                };

                                var jsonStr = JSON.stringify(exportObj, null, 2);
                                var blob = new Blob([jsonStr], { type: 'application/json' });
                                var url = URL.createObjectURL(blob);

                                var a = document.createElement('a');
                                a.href = url;
                                a.download = 'smart-bookmark-backup-' + getDateString() + '.json';
                                a.style.display = 'none';
                                document.body.appendChild(a);
                                a.click();

                                // 清理
                                setTimeout(function () {
                                    document.body.removeChild(a);
                                    URL.revokeObjectURL(url);
                                }, 100);

                                // 计算统计信息
                                var stats = buildStats(exportObj.data);
                                resolve({
                                    success: true,
                                    message: stats + ' (v2)'
                                });
                            } catch (err) {
                                resolve({ success: false, message: 'Export failed: ' + err.message });
                            }
                        }).catch(function (err) {
                            resolve({ success: false, message: 'Export failed to read bookmark tree: ' + err.message });
                        });
                    } catch (e) {
                        resolve({ success: false, message: 'Export failed: ' + e.message });
                    }
                });
            } catch (e) {
                resolve({ success: false, message: 'Export failed: ' + e.message });
            }
        });
    }

    /**
     * 校验并清理标签表：仅保留合法字符串标签数组，过滤非字符串/超长/重复项
     * @param {Object} table - { id: [...tags] }
     * @returns {Object} 清理后的表
     */
    function sanitizeTagTable(table) {
        if (!table || typeof table !== 'object') return {};
        var clean = {};
        var keys = Object.keys(table);
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            var val = table[key];
            if (Array.isArray(val)) {
                var normalized = sanitizeTagList(val);
                if (normalized.length > 0) {
                    clean[key] = normalized;
                }
            }
            // 非数组或不含合法字符串标签的条目直接丢弃
        }
        return clean;
    }

    /**
     * 校验并清理标签筛选统计表
     * @param {Object} stats
     * @returns {Object}
     */
    function sanitizeTagFilterStats(stats) {
        if (!stats || typeof stats !== 'object') return {};
        var clean = {};
        var keys = Object.keys(stats);
        for (var i = 0; i < keys.length; i++) {
            var rawKey = keys[i];
            var key = rawKey.trim().toLowerCase();
            if (!key) continue;
            var item = stats[rawKey];
            if (!item || typeof item !== 'object') continue;
            var label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : rawKey;
            var hitCount = Number(item.hitCount);
            var lastUsedAt = Number(item.lastUsedAt);
            clean[key] = {
                label: label.length > MAX_TAG_LENGTH ? label.substring(0, MAX_TAG_LENGTH) : label,
                hitCount: Number.isFinite(hitCount) && hitCount > 0 ? hitCount : 0,
                lastUsedAt: Number.isFinite(lastUsedAt) && lastUsedAt > 0 ? lastUsedAt : 0
            };
        }
        return clean;
    }

    /**
     * 校验并清理查询历史表：确保每条记录包含合法的 count 与 lastUsed 数值
     * @param {Object} history
     * @returns {Object}
     */
    function sanitizeQueryHistory(history) {
        if (!history || typeof history !== 'object') return {};
        var clean = {};
        var queries = Object.keys(history);
        for (var i = 0; i < queries.length; i++) {
            var q = queries[i];
            var entry = history[q];
            if (!entry || typeof entry !== 'object') continue;
            var cleanEntry = {};
            var hasAny = false;
            var bmIds = Object.keys(entry);
            for (var j = 0; j < bmIds.length; j++) {
                var bmId = bmIds[j];
                var record = entry[bmId];
                if (!record || typeof record !== 'object') continue;
                var count = Number(record.count);
                var lastUsed = Number(record.lastUsed);
                if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(lastUsed) || lastUsed < 0) {
                    continue;
                }
                cleanEntry[bmId] = { count: count, lastUsed: lastUsed };
                hasAny = true;
            }
            if (hasAny) {
                clean[q] = cleanEntry;
            }
        }
        return clean;
    }

    /**
     * 校验并清理置顶表：确保每个条目的值是数字（时间戳）
     * @param {Object} table - { id: timestamp }
     * @returns {Object} 清理后的表
     */
    function sanitizePinTable(table) {
        if (!table || typeof table !== 'object') return {};
        var clean = {};
        var keys = Object.keys(table);
        for (var i = 0; i < keys.length; i++) {
            var val = table[keys[i]];
            if (typeof val === 'number' && val > 0) {
                clean[keys[i]] = val;
            }
            // 非法值丢弃
        }
        return clean;
    }

    function hasValidEntitiesObject(entities) {
        if (!entities || typeof entities !== 'object' || Array.isArray(entities)) {
            return false;
        }
        var hasBookmarksMap = !!(entities.bookmarks && typeof entities.bookmarks === 'object' && !Array.isArray(entities.bookmarks));
        var hasFoldersMap = !!(entities.folders && typeof entities.folders === 'object' && !Array.isArray(entities.folders));
        return hasBookmarksMap || hasFoldersMap;
    }

    function collectIdBoundRefs(data) {
        var bookmarkIds = {};
        var folderIds = {};
        if (!data || typeof data !== 'object') {
            return { bookmarkIds: [], folderIds: [], totalIds: 0 };
        }
        if (data.tags && typeof data.tags === 'object') {
            if (data.tags.bookmarks && typeof data.tags.bookmarks === 'object') {
                var bmTagKeys = Object.keys(data.tags.bookmarks);
                for (var i = 0; i < bmTagKeys.length; i++) bookmarkIds[bmTagKeys[i]] = true;
            }
            if (data.tags.folders && typeof data.tags.folders === 'object') {
                var fdTagKeys = Object.keys(data.tags.folders);
                for (var j = 0; j < fdTagKeys.length; j++) folderIds[fdTagKeys[j]] = true;
            }
        }
        if (data.pins && typeof data.pins === 'object') {
            if (data.pins.bookmarks && typeof data.pins.bookmarks === 'object') {
                var bmPinKeys = Object.keys(data.pins.bookmarks);
                for (var p1 = 0; p1 < bmPinKeys.length; p1++) bookmarkIds[bmPinKeys[p1]] = true;
            }
            if (data.pins.folders && typeof data.pins.folders === 'object') {
                var fdPinKeys = Object.keys(data.pins.folders);
                for (var p2 = 0; p2 < fdPinKeys.length; p2++) folderIds[fdPinKeys[p2]] = true;
            }
        }
        if (data.queryHistory && typeof data.queryHistory === 'object') {
            var qKeys = Object.keys(data.queryHistory);
            for (var q = 0; q < qKeys.length; q++) {
                var qEntry = data.queryHistory[qKeys[q]];
                if (qEntry && typeof qEntry === 'object') {
                    var qBmKeys = Object.keys(qEntry);
                    for (var qk = 0; qk < qBmKeys.length; qk++) bookmarkIds[qBmKeys[qk]] = true;
                }
            }
        }
        var bmList = Object.keys(bookmarkIds);
        var fdList = Object.keys(folderIds);
        return {
            bookmarkIds: bmList,
            folderIds: fdList,
            totalIds: bmList.length + fdList.length
        };
    }

    function analyzeLegacyV1Ids(data, localFolders, localBookmarks) {
        var refs = collectIdBoundRefs(data);
        var localBmSet = {};
        for (var i = 0; i < (localBookmarks || []).length; i++) {
            if (localBookmarks[i] && localBookmarks[i].id) {
                localBmSet[localBookmarks[i].id] = true;
            }
        }
        var localFdSet = {};
        for (var j = 0; j < (localFolders || []).length; j++) {
            if (localFolders[j] && localFolders[j].id) {
                localFdSet[localFolders[j].id] = true;
            }
        }
        var missing = 0;
        for (var bi = 0; bi < refs.bookmarkIds.length; bi++) {
            if (!localBmSet[refs.bookmarkIds[bi]]) missing++;
        }
        for (var fi = 0; fi < refs.folderIds.length; fi++) {
            if (!localFdSet[refs.folderIds[fi]]) missing++;
        }
        return {
            totalIds: refs.totalIds,
            missingLocalIds: missing
        };
    }

    /**
     * 从 JSON 字符串导入数据（真正的覆盖模式：先清除再写入）
     * @param {string} jsonString - 导出的 JSON 字符串
     * @param {{allowLegacyV1?: boolean}=} options - 可选导入配置
     * @returns {Promise<{success: boolean, message: string, requiresConfirmation?: boolean, reason?: string, legacyStats?: Object}>}
     */
    function importData(jsonString, options) {
        options = options || {};
        return new Promise(function (resolve) {
            try {
                if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                    resolve({ success: false, message: 'Chrome storage API not available' });
                    return;
                }

                var parsed;
                try {
                    parsed = JSON.parse(jsonString);
                } catch (e) {
                    resolve({ success: false, message: 'JSON parse error' });
                    return;
                }

                // 校验格式
                if (!parsed || typeof parsed !== 'object' || !parsed.version || !parsed.data) {
                    resolve({ success: false, message: 'Invalid backup format' });
                    return;
                }

                if (parsed.version > FORMAT_VERSION) {
                    resolve({ success: false, message: 'Unsupported version: ' + parsed.version });
                    return;
                }

                fetchBookmarksAndFolders().then(function (localData) {
                    try {
                        var data = parsed.data;
                        var remapNote = '';
                        var hasValidEntities = hasValidEntitiesObject(parsed.entities);

                        if (hasValidEntities) {
                            var remapResult = remapImportData(parsed, localData.folders, localData.bookmarks);
                            if (remapResult) {
                                var rawRefs = collectIdBoundRefs(parsed.data);
                                var hadEntities = (remapResult.stats.totalBookmarksInEntities + remapResult.stats.totalFoldersInEntities) > 0;
                                var nothingMatched = remapResult.stats.matchedBookmarks === 0 && remapResult.stats.matchedFolders === 0;
                                if ((hadEntities || rawRefs.totalIds > 0) && nothingMatched) {
                                    resolve({
                                        success: false,
                                        message: '无法匹配本地书签，已取消导入以免清空现有标签。请确认浏览器书签已同步后再试。'
                                    });
                                    return;
                                }
                                data = remapResult.remappedData;
                                remapNote = ' (跨设备已恢复 ' + remapResult.stats.matchedBookmarks + ' 书签, ' + remapResult.stats.matchedFolders + ' 文件夹';
                                var unmatchedTotal = (remapResult.stats.unmatchedBookmarks || 0) + (remapResult.stats.unmatchedFolders || 0);
                                if (unmatchedTotal > 0) {
                                    remapNote += ', 未匹配 ' + unmatchedTotal;
                                }
                                remapNote += ')';
                            }
                        } else if (parsed.version >= 2) {
                            resolve({
                                success: false,
                                message: '备份文件缺少跨设备书签映射信息 (entities)，已取消导入以防标签错位。请重新导出 v2 备份。'
                            });
                            return;
                        } else if (parsed.version === 1) {
                            var legacyCheck = analyzeLegacyV1Ids(parsed.data, localData.folders, localData.bookmarks);
                            if (legacyCheck.totalIds > 0 && !options.allowLegacyV1) {
                                resolve({
                                    success: false,
                                    requiresConfirmation: true,
                                    reason: 'legacy_v1',
                                    legacyStats: {
                                        totalIds: legacyCheck.totalIds,
                                        missingLocalIds: legacyCheck.missingLocalIds,
                                        extensionVersion: parsed.extensionVersion || '1.0.1',
                                        exportedAt: parsed.exportedAt || ''
                                    },
                                    message: '检测到旧版 v1 备份（不含网址信息），跨设备导入会导致标签映射到错误网址。请在原设备升级扩展后重新导出 v2 备份；若确认仅在原设备恢复，请确认后继续。'
                                });
                                return;
                            }
                            remapNote = ' (v1 单机备份，已按原始 ID 导入)';
                        } else {
                            resolve({ success: false, message: 'Unsupported version: ' + parsed.version });
                            return;
                        }

                        // 真正的覆盖模式：为所有导出 key 构建写入数据
                        // 备份文件中缺失/null 的字段 → 写入空值清除旧数据
                        var writeData = {};

                        // 标签数据：深度校验每个条目是否为数组
                        if (data.tags && typeof data.tags === 'object') {
                            writeData['smart_bookmark_tags_v1'] = {
                                bookmarks: sanitizeTagTable(data.tags.bookmarks),
                                folders: sanitizeTagTable(data.tags.folders)
                            };
                        } else {
                            // 备份中无标签 → 清空本地标签
                            writeData['smart_bookmark_tags_v1'] = { bookmarks: {}, folders: {} };
                        }

                        // 标签筛选统计
                        if (data.tagFilterStats && typeof data.tagFilterStats === 'object') {
                            writeData['smart_bookmark_tag_filter_stats_v1'] = sanitizeTagFilterStats(data.tagFilterStats);
                        } else {
                            writeData['smart_bookmark_tag_filter_stats_v1'] = {};
                        }

                        // 置顶数据：深度校验每个条目是否为数字
                        if (data.pins && typeof data.pins === 'object') {
                            writeData['smart_bookmark_pins_v1'] = {
                                bookmarks: sanitizePinTable(data.pins.bookmarks),
                                folders: sanitizePinTable(data.pins.folders)
                            };
                        } else {
                            writeData['smart_bookmark_pins_v1'] = { bookmarks: {}, folders: {} };
                        }

                        // 搜索历史
                        if (data.queryHistory && typeof data.queryHistory === 'object') {
                            writeData['queryHistory'] = sanitizeQueryHistory(data.queryHistory);
                        } else {
                            writeData['queryHistory'] = {};
                        }

                        // 覆盖写入：优先走后台共享写入队列，与 recordQueryClick 严格串行；无后台通信时降级直写
                        var persistImportData = function (payload) {
                            return new Promise(function (resolvePersist) {
                                var directWrite = function () {
                                    chrome.storage.local.set(payload, function () {
                                        if (chrome.runtime && chrome.runtime.lastError) {
                                            resolvePersist({ success: false, error: chrome.runtime.lastError.message });
                                            return;
                                        }
                                        resolvePersist({ success: true });
                                    });
                                };

                                if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
                                    try {
                                        chrome.runtime.sendMessage({
                                            action: 'importStorageData',
                                            writeData: payload
                                        }, function (resp) {
                                            if (chrome.runtime.lastError || !resp || typeof resp.success !== 'boolean') {
                                                directWrite();
                                                return;
                                            }
                                            resolvePersist(resp);
                                        });
                                        return;
                                    } catch (sendErr) {
                                        directWrite();
                                        return;
                                    }
                                }

                                directWrite();
                            });
                        };

                        persistImportData(writeData).then(function (persistResult) {
                            if (!persistResult || !persistResult.success) {
                                resolve({
                                    success: false,
                                    message: 'Storage write error: ' + (persistResult && persistResult.error ? persistResult.error : 'Unknown error')
                                });
                                return;
                            }

                            // 刷新内存中所有缓存（含 queryHistory）
                            refreshInMemoryData().then(function () {
                                var stats = buildStats(data);
                                resolve({
                                    success: true,
                                    message: stats + remapNote
                                });
                            });
                        });
                    } catch (err) {
                        resolve({ success: false, message: 'Import processing failed: ' + err.message });
                    }
                }).catch(function (fetchErr) {
                    resolve({
                        success: false,
                        message: '读取本地书签失败，已取消导入: ' + (fetchErr && fetchErr.message ? fetchErr.message : String(fetchErr))
                    });
                });
            } catch (e) {
                resolve({ success: false, message: 'Import failed: ' + e.message });
            }
        });
    }

    /**
     * 打开文件选择器并导入
     * @param {{confirmLegacyV1?: Function}=} options - 可选回调配置
     * @returns {Promise<{success: boolean, message: string, cancelled?: boolean}>}
     */
    function pickFileAndImport(options) {
        options = options || {};
        return new Promise(function (resolve) {
            var resolved = false;
            var changeTriggered = false; // change 事件已触发（文件已选中、正在读取）

            function safeResolve(result) {
                if (resolved) return;
                resolved = true;
                resolve(result);
            }

            try {
                var input = document.createElement('input');
                input.type = 'file';
                input.accept = '.json';
                input.style.display = 'none';

                // 清理 input 元素
                function cleanupInput() {
                    try {
                        if (input.parentNode) {
                            input.parentNode.removeChild(input);
                        }
                    } catch (e) { }
                }

                input.addEventListener('change', function (e) {
                    changeTriggered = true; // 立即标记：用户已选择文件

                    var file = e.target.files && e.target.files[0];
                    if (!file) {
                        cleanupInput();
                        safeResolve({ success: false, message: 'No file selected' });
                        return;
                    }

                    var reader = new FileReader();
                    reader.onload = function (event) {
                        cleanupInput();
                        var rawContent = event.target.result;
                        importData(rawContent).then(function (result) {
                            if (result && result.requiresConfirmation && result.reason === 'legacy_v1' &&
                                typeof options.confirmLegacyV1 === 'function') {
                                Promise.resolve(options.confirmLegacyV1(result)).then(function (confirmed) {
                                    if (!confirmed) {
                                        safeResolve({ success: false, cancelled: true, message: 'Cancelled' });
                                        return;
                                    }
                                    importData(rawContent, { allowLegacyV1: true }).then(safeResolve);
                                }).catch(function () {
                                    safeResolve({ success: false, cancelled: true, message: 'Cancelled' });
                                });
                                return;
                            }
                            safeResolve(result);
                        });
                    };
                    reader.onerror = function () {
                        cleanupInput();
                        safeResolve({ success: false, message: 'File read error' });
                    };
                    reader.readAsText(file);
                });

                document.body.appendChild(input);
                input.click();

                // 处理用户取消选择：监听 focus 回到 window
                // 浏览器在文件选择器关闭后会将焦点返回到 window
                function onWindowFocus() {
                    // 延迟检查，给 change 事件留出触发时间
                    setTimeout(function () {
                        // 只有 change 事件从未触发过才认为是"取消"
                        if (!changeTriggered && !resolved) {
                            cleanupInput();
                            safeResolve({ success: false, cancelled: true, message: 'Cancelled' });
                        }
                    }, 500);
                    window.removeEventListener('focus', onWindowFocus);
                }
                window.addEventListener('focus', onWindowFocus);
            } catch (e) {
                safeResolve({ success: false, message: 'File picker error: ' + e.message });
            }
        });
    }

    /**
     * 刷新内存中的标签、置顶和搜索历史数据
     * @returns {Promise}
     */
    function refreshInMemoryData() {
        var promises = [];

        // 重新加载标签
        if (window.SMART_BOOKMARK_TAGS && typeof window.SMART_BOOKMARK_TAGS.loadTags === 'function') {
            promises.push(window.SMART_BOOKMARK_TAGS.loadTags());
        }

        // 重新加载置顶
        if (window.SMART_BOOKMARK_PINS && typeof window.SMART_BOOKMARK_PINS.loadPins === 'function') {
            promises.push(window.SMART_BOOKMARK_PINS.loadPins());
        }

        // 重新加载搜索历史：将内存缓存置 null 后从 storage 重读
        if (window.SMART_BOOKMARK_QUERY_HISTORY && typeof window.SMART_BOOKMARK_QUERY_HISTORY.reloadHistory === 'function') {
            promises.push(window.SMART_BOOKMARK_QUERY_HISTORY.reloadHistory());
        }

        if (promises.length === 0) {
            return Promise.resolve();
        }

        return Promise.all(promises).catch(function () {
            // 忽略刷新错误
        });
    }

    /**
     * 构建统计摘要
     * @param {Object} data - 导出/导入的数据对象
     * @returns {string} 统计摘要
     */
    function buildStats(data) {
        var parts = [];

        if (data.tags) {
            var bmTagCount = data.tags.bookmarks ? Object.keys(data.tags.bookmarks).length : 0;
            var fdTagCount = data.tags.folders ? Object.keys(data.tags.folders).length : 0;
            if (bmTagCount + fdTagCount > 0) {
                parts.push((bmTagCount + fdTagCount) + ' tags');
            }
        }

        if (data.pins) {
            var bmPinCount = data.pins.bookmarks ? Object.keys(data.pins.bookmarks).length : 0;
            var fdPinCount = data.pins.folders ? Object.keys(data.pins.folders).length : 0;
            if (bmPinCount + fdPinCount > 0) {
                parts.push((bmPinCount + fdPinCount) + ' pins');
            }
        }

        if (data.queryHistory) {
            var queryCount = Object.keys(data.queryHistory).length;
            if (queryCount > 0) {
                parts.push(queryCount + ' queries');
            }
        }

        return parts.length > 0 ? parts.join(', ') : 'empty';
    }

    // 暴露到全局
    window.SMART_BOOKMARK_DATA_IO = {
        exportData: exportData,
        importData: importData,
        pickFileAndImport: pickFileAndImport
    };
})();
