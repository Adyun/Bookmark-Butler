// Search engine for the Smart Bookmark Extension

/**
 * 搜索索引类 - 用于优化搜索性能
 */
function SearchIndex() {
  this.titleIndex = new Map(); // 标题倒排索引
  this.urlIndex = new Map();    // URL倒排索引
  this.trieIndex = null;        // Trie索引，用于前缀搜索
  this.itemOrder = new Map();   // 记录原始输入顺序，确保同分结果与回退搜索排序一致
  this.built = false;           // 索引是否已构建
  this._buildGeneration = 0;    // 防并发构建代次标识
}

/**
 * 构建搜索索引（分块异步构建以防阻塞）
 * @param {Array} items - 要索引的项目（文件夹或书签）
 * @param {string} type - 项目类型 ('folders' 或 'bookmarks')
 * @param {Function} [onComplete] - 完成回调
 */
SearchIndex.prototype.buildIndex = function (items, type, onComplete) {
  // 清空现有索引
  this.titleIndex.clear();
  this.urlIndex.clear();
  this.itemOrder.clear();
  this.trieIndex = new Trie();
  this.built = false;

  var self = this;
  var i = 0;
  var generation = ++this._buildGeneration;

  function processChunk() {
    // 发现已被新任务抢占，则中止执行
    if (generation !== self._buildGeneration) return;

    var start = performance.now();

    // 每次处理一个分块，或直到时间超过 10ms，以免卡顿UI
    while (i < items.length && (performance.now() - start < 10)) {
      var item = items[i];
      if (item && item.id != null && !self.itemOrder.has(item.id)) {
        self.itemOrder.set(item.id, i);
      }

      if (type === 'folders') {
        self.indexFolder(item);
      } else if (type === 'bookmarks') {
        self.indexBookmark(item);
      }
      i++;
    }

    if (i < items.length) {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(processChunk);
      } else {
        setTimeout(processChunk, 0);
      }
    } else {
      self.built = true;
      if (typeof onComplete === 'function') {
        onComplete();
      }
      // console.log('Search index built asynchronously for ' + items.length + ' ' + type);
    }
  }

  processChunk();
};

/**
 * 索引文件夹
 * @param {Object} folder - 文件夹对象
 */
SearchIndex.prototype.indexFolder = function (folder) {
  if (!folder || !folder.title) return;

  var title = folder.title.toLowerCase();
  var words = this.tokenize(title);

  // 为每个词建立索引
  for (var i = 0; i < words.length; i++) {
    var word = words[i];
    if (!this.titleIndex.has(word)) {
      this.titleIndex.set(word, []);
    }
    this.titleIndex.get(word).push(folder);
  }

  // 添加到Trie索引用于前缀搜索
  this.trieIndex.insert(title, folder);

  // 索引标签
  if (folder.tags && Array.isArray(folder.tags)) {
    var seenTokens = {};
    for (var fi = 0; fi < words.length; fi++) seenTokens[words[fi]] = true;
    for (var t = 0; t < folder.tags.length; t++) {
      if (typeof folder.tags[t] !== 'string') continue;
      var tagText = folder.tags[t].toLowerCase();
      var tagWords = this.tokenize(tagText);
      for (var tw = 0; tw < tagWords.length; tw++) {
        var token = tagWords[tw];
        if (seenTokens[token]) continue;
        seenTokens[token] = true;
        if (!this.titleIndex.has(token)) {
          this.titleIndex.set(token, []);
        }
        this.titleIndex.get(token).push(folder);
      }
      this.trieIndex.insert(tagText, folder);
    }
  }
};

/**
 * 索引书签
 * @param {Object} bookmark - 书签对象
 */
SearchIndex.prototype.indexBookmark = function (bookmark) {
  if (!bookmark || (!bookmark.title && !bookmark.url)) return;

  var seenTitleTokens = {};

  // 索引标题
  if (bookmark.title) {
    var title = bookmark.title.toLowerCase();
    var titleWords = this.tokenize(title);

    for (var i = 0; i < titleWords.length; i++) {
      var word = titleWords[i];
      if (seenTitleTokens[word]) continue;
      seenTitleTokens[word] = true;
      if (!this.titleIndex.has(word)) {
        this.titleIndex.set(word, []);
      }
      this.titleIndex.get(word).push(bookmark);
    }

    // 添加到Trie索引
    this.trieIndex.insert(title, bookmark);
  }

  // 索引URL
  if (bookmark.url) {
    var url = bookmark.url.toLowerCase();
    var urlWords = this.tokenize(url);

    for (var u = 0; u < urlWords.length; u++) {
      var urlWord = urlWords[u];
      if (!this.urlIndex.has(urlWord)) {
        this.urlIndex.set(urlWord, []);
      }
      this.urlIndex.get(urlWord).push(bookmark);
    }
  }

  // 索引标签
  if (bookmark.tags && Array.isArray(bookmark.tags)) {
    for (var t = 0; t < bookmark.tags.length; t++) {
      if (typeof bookmark.tags[t] !== 'string') continue;
      var tagText = bookmark.tags[t].toLowerCase();
      var tagWords = this.tokenize(tagText);
      for (var tw = 0; tw < tagWords.length; tw++) {
        var tagToken = tagWords[tw];
        if (seenTitleTokens[tagToken]) continue;
        seenTitleTokens[tagToken] = true;
        if (!this.titleIndex.has(tagToken)) {
          this.titleIndex.set(tagToken, []);
        }
        this.titleIndex.get(tagToken).push(bookmark);
      }
      this.trieIndex.insert(tagText, bookmark);
    }
  }
};

/**
 * 分词处理
 * @param {string} text - 要分词的文本
 * @returns {Array} 分词结果
 */
SearchIndex.prototype.tokenize = function (text) {
  var words = [];
  var addedWords = {}; // 用于去重

  // 按空格和标点符号分割
  var basicWords = text.split(/[\s\-_\.\/:]+/).filter(function (word) {
    return word.length > 0;
  });

  // 添加词到结果中（去重）
  var addWord = function (word) {
    if (!addedWords[word] && word.length > 0) {
      words.push(word);
      addedWords[word] = true;
    }
  };

  // 对每个基础词进行进一步处理
  for (var i = 0; i < basicWords.length; i++) {
    var word = basicWords[i];
    addWord(word); // 保留原始词

    // 对于长度大于1的词，生成有意义的子字符串（用于中文支持）
    if (word.length > 1) {
      // 对于较短的词（长度<=6），生成所有子字符串
      if (word.length <= 6) {
        // 生成长度为1到word.length-1的子字符串
        for (var len = 1; len < word.length; len++) {
          for (var start = 0; start <= word.length - len; start++) {
            var substring = word.substring(start, start + len);
            addWord(substring);
          }
        }
      } else {
        // 对于较长的词，只生成前缀、后缀和一些有意义的子字符串

        // 生成前缀（长度2-4）
        for (var prefixLen = 2; prefixLen <= Math.min(4, word.length); prefixLen++) {
          addWord(word.substring(0, prefixLen));
        }

        // 生成后缀（长度2-4）
        for (var suffixLen = 2; suffixLen <= Math.min(4, word.length); suffixLen++) {
          addWord(word.substring(word.length - suffixLen));
        }

        // 生成中间的子字符串（长度2-3）
        for (var midLen = 2; midLen <= 3 && midLen < word.length; midLen++) {
          for (var midStart = 1; midStart <= word.length - midLen - 1; midStart++) {
            addWord(word.substring(midStart, midStart + midLen));
          }
        }

        // 生成单字符
        for (var j = 0; j < word.length; j++) {
          addWord(word.charAt(j));
        }
      }
    }
  }

  return words;
};

/**
 * 将查询词转换为保证无漏召回的最小探针集合（避免查询时拆出单字符造成全量召回）
 * 索引保证任意词的所有长度 1..3 子串均已入库，因此对长度 >3 的子词提取步长为 3 的覆盖 3-gram 并取交集即可保证 100% 召回
 * @param {string} queryLower
 * @returns {Array<string>|null} 纯标点查询返回 null 以交由回退扫描
 */
SearchIndex.prototype.extractQueryProbes = function (queryLower) {
  var trimmed = (queryLower || '').trim();
  if (!trimmed) return [];

  var keywords = trimmed.split(/\s+/).filter(function (k) { return k.length > 0; });
  var probes = [];
  var seen = {};

  for (var i = 0; i < keywords.length; i++) {
    var subTokens = keywords[i].split(/[\s\-_\.\/:]+/).filter(function (s) { return s.length > 0; });
    if (subTokens.length === 0) {
      return null;
    }

    for (var j = 0; j < subTokens.length; j++) {
      var token = subTokens[j];
      if (token.length <= 3) {
        if (!seen[token]) {
          seen[token] = true;
          probes.push(token);
        }
      } else {
        for (var pos = 0; pos <= token.length - 3; pos += 3) {
          var gram = token.substring(pos, pos + 3);
          if (!seen[gram]) {
            seen[gram] = true;
            probes.push(gram);
          }
        }
        var tail = token.substring(token.length - 3);
        if (!seen[tail]) {
          seen[tail] = true;
          probes.push(tail);
        }
      }
    }
  }

  return probes;
};

/**
 * 复制项目并附加分数（不原地修改原始对象）
 */
function cloneItemWithScore(item, score, type) {
  var cloned = {
    id: item.id,
    title: item.title,
    score: score,
    tags: Array.isArray(item.tags) ? item.tags.slice() : []
  };

  if (type === 'folders') {
    cloned.bookmarkCount = item.bookmarkCount;
    cloned.subFolderCount = item.subFolderCount;
    cloned.activity = item.activity;
    cloned.parentId = item.parentId;
  } else {
    cloned.url = item.url;
    cloned.parentId = item.parentId;
  }

  return cloned;
}

/**
 * 使用索引搜索（与回退搜索共用同一套打分逻辑，且不原地修改原始数据）
 * @param {string} query - 搜索查询
 * @param {string} type - 搜索类型 ('folders' 或 'bookmarks')
 * @param {Function} [scoreFn] - 统一打分函数
 * @returns {Array|null} 搜索结果，无法走索引时返回 null
 */
SearchIndex.prototype.search = function (query, type, scoreFn) {
  if (!this.built || !query) return [];

  var queryLower = query.toLowerCase();
  var probes = this.extractQueryProbes(queryLower);
  if (probes === null) {
    return null;
  }
  if (probes.length === 0) {
    return [];
  }

  // 为每个探针收集 postings 列表，按估算规模从小到大排序后再求交集
  var probeBuckets = [];
  for (var p = 0; p < probes.length; p++) {
    var probe = probes[p];
    var titleMatches = this.titleIndex.get(probe) || null;
    var urlMatches = type === 'bookmarks' ? (this.urlIndex.get(probe) || null) : null;
    var estimatedSize = (titleMatches ? titleMatches.length : 0) + (urlMatches ? urlMatches.length : 0);
    if (estimatedSize === 0) {
      return [];
    }
    probeBuckets.push({
      titleMatches: titleMatches,
      urlMatches: urlMatches,
      size: estimatedSize
    });
  }

  probeBuckets.sort(function (a, b) {
    return a.size - b.size;
  });

  // 从最小桶构建初始候选集
  var candidates = new Map();
  var firstBucket = probeBuckets[0];
  if (firstBucket.titleMatches) {
    for (var f1 = 0; f1 < firstBucket.titleMatches.length; f1++) {
      var item1 = firstBucket.titleMatches[f1];
      if (item1 && item1.id != null) candidates.set(item1.id, item1);
    }
  }
  if (firstBucket.urlMatches) {
    for (var f2 = 0; f2 < firstBucket.urlMatches.length; f2++) {
      var item2 = firstBucket.urlMatches[f2];
      if (item2 && item2.id != null) candidates.set(item2.id, item2);
    }
  }

  // 与其余探针桶求交集
  for (var b = 1; b < probeBuckets.length && candidates.size > 0; b++) {
    var bucket = probeBuckets[b];
    var nextCandidates = new Map();
    if (bucket.titleMatches) {
      for (var t1 = 0; t1 < bucket.titleMatches.length; t1++) {
        var tItem = bucket.titleMatches[t1];
        if (tItem && candidates.has(tItem.id)) {
          nextCandidates.set(tItem.id, tItem);
        }
      }
    }
    if (bucket.urlMatches) {
      for (var u1 = 0; u1 < bucket.urlMatches.length; u1++) {
        var uItem = bucket.urlMatches[u1];
        if (uItem && candidates.has(uItem.id)) {
          nextCandidates.set(uItem.id, uItem);
        }
      }
    }
    candidates = nextCandidates;
  }

  // 使用统一打分函数计算分数，并复制对象避免原地改写 score
  var finalResults = Array.from(candidates.values());
  var filteredResults = [];

  for (var m = 0; m < finalResults.length; m++) {
    var candidate = finalResults[m];
    var score = typeof scoreFn === 'function'
      ? scoreFn(candidate, query)
      : this.calculateScore(candidate, query);
    if (score > 0) {
      filteredResults.push(cloneItemWithScore(candidate, score, type));
    }
  }

  var itemOrder = this.itemOrder;
  filteredResults.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    var orderA = itemOrder.has(a.id) ? itemOrder.get(a.id) : Number.MAX_SAFE_INTEGER;
    var orderB = itemOrder.has(b.id) ? itemOrder.get(b.id) : Number.MAX_SAFE_INTEGER;
    return orderA - orderB;
  });

  return filteredResults;
};

/**
 * 计算搜索分数（兜底实现，与 SearchEngine 保持一致）
 * @param {Object} item - 搜索结果项
 * @param {string} query - 搜索查询
 * @returns {number} 分数
 */
SearchIndex.prototype.calculateScore = function (item, query) {
  if (!item || !query) return 0;
  if (item.url) {
    return SearchEngine.prototype.calculateBookmarkScore(item, query);
  }
  return SearchEngine.prototype.calculateFolderScore(item, query);
};

/**
 * Trie树实现 - 用于高效的前缀搜索
 */
function Trie() {
  this.root = {};
  this.END_SYMBOL = '$';
}

/**
 * 向Trie中插入单词
 * @param {string} word - 要插入的单词
 * @param {Object} data - 关联的数据
 */
Trie.prototype.insert = function (word, data) {
  var node = this.root;

  for (var i = 0; i < word.length; i++) {
    var char = word[i];
    if (!node[char]) {
      node[char] = {};
    }
    node = node[char];
  }

  // 在单词结尾存储数据
  if (!node[this.END_SYMBOL]) {
    node[this.END_SYMBOL] = [];
  }
  node[this.END_SYMBOL].push(data);
};

/**
 * 搜索前缀
 * @param {string} prefix - 前缀
 * @returns {Array} 匹配的数据数组
 */
Trie.prototype.searchPrefix = function (prefix) {
  var node = this.root;
  var results = [];

  // 遍历到前缀的最后一个字符
  for (var i = 0; i < prefix.length; i++) {
    var char = prefix[i];
    if (!node[char]) {
      return results; // 没有匹配的前缀
    }
    node = node[char];
  }

  // 收集所有以该前缀开头的单词的数据
  this.collectAllData(node, results);

  return results;
};

/**
 * 收集节点下的所有数据
 * @param {Object} node - 当前节点
 * @param {Array} results - 结果数组
 */
Trie.prototype.collectAllData = function (node, results) {
  // 检查当前节点是否有结束符号
  if (node[this.END_SYMBOL]) {
    results.push.apply(results, node[this.END_SYMBOL]);
  }

  // 递归收集子节点的数据
  for (var key in node) {
    if (key !== this.END_SYMBOL) {
      this.collectAllData(node[key], results);
    }
  }
};

/**
 * 搜索引擎类
 */
function SearchEngine() {
  this.folderIndex = new SearchIndex();
  this.bookmarkIndex = new SearchIndex();
  this.indexBuilt = false;
  this._buildGeneration = 0; // 防并发构建代次标识
}

/**
 * 搜索文件夹
 * @param {string} query - 搜索关键词
 * @param {Array} folders - 待搜索文件夹列表
 * @returns {Array} 匹配的文件夹，按相关性排序
 */
/**
 * 构建搜索索引 (异步分块构建)
 * @param {Array} folders - 文件夹数组
 * @param {Array} bookmarks - 书签数组
 */
SearchEngine.prototype.buildIndexes = function (folders, bookmarks) {
  var self = this;
  var generation = ++this._buildGeneration;
  this.indexBuilt = false;

  this.folderIndex.buildIndex(folders, 'folders', function () {
    // 旧任务的回调被新一轮 buildIndexes 抢占，中止后续构建
    if (generation !== self._buildGeneration) return;
    self.bookmarkIndex.buildIndex(bookmarks, 'bookmarks', function () {
      // 同样校验代次，防止旧回调将 indexBuilt 提前置为 true
      if (generation !== self._buildGeneration) return;
      self.indexBuilt = true;
    });
  });
};

/**
 * 搜索文件夹
 * @param {string} query - 搜索关键词
 * @param {Array} folders - 待搜索文件夹列表
 * @returns {Array} 匹配的文件夹，按相关性排序
 */
SearchEngine.prototype.search = function (query, folders) {
  var list = Array.isArray(folders) ? folders : [];
  if (!query || query.trim() === '') {
    // 返回浅拷贝并附加默认分数，不原地改写原始对象
    var emptyResults = [];
    for (var i = 0; i < list.length; i++) {
      emptyResults.push(cloneItemWithScore(list[i], 1, 'folders'));
    }
    return emptyResults;
  }

  if (this.indexBuilt) {
    var self = this;
    var indexedResults = this.folderIndex.search(query, 'folders', function (item, q) {
      return self.calculateFolderScore(item, q);
    });
    if (indexedResults !== null) {
      return indexedResults;
    }
  }

  return this.fallbackSearch(query, list, 'folders');
};

/**
 * 搜索书签
 * @param {string} query - 搜索关键词
 * @param {Array} bookmarks - 待搜索书签列表
 * @returns {Array} 匹配的书签，按相关性排序
 */
SearchEngine.prototype.searchBookmarks = function (query, bookmarks) {
  var list = Array.isArray(bookmarks) ? bookmarks : [];
  if (!query || query.trim() === '') {
    // 返回浅拷贝并附加默认分数，不原地改写原始对象
    var emptyResults = [];
    for (var i = 0; i < list.length; i++) {
      emptyResults.push(cloneItemWithScore(list[i], 1, 'bookmarks'));
    }
    return emptyResults;
  }

  if (this.indexBuilt) {
    var self = this;
    var indexedResults = this.bookmarkIndex.search(query, 'bookmarks', function (item, q) {
      return self.calculateBookmarkScore(item, q);
    });
    if (indexedResults !== null) {
      return indexedResults;
    }
  }

  return this.fallbackSearch(query, list, 'bookmarks');
};

SearchEngine.prototype.shouldUseFallbackSearch = function (query, indexedResults) {
  if (!this.indexBuilt) return true;
  if (indexedResults === null) return true;
  return false;
};

/**
 * 回退搜索方法（原始搜索算法）
 * @param {string} query - 搜索关键词
 * @param {Array} items - 待搜索项目列表
 * @param {string} type - 项目类型 ('folders' 或 'bookmarks')
 * @returns {Array} 匹配的项目，按相关性排序
 */
SearchEngine.prototype.fallbackSearch = function (query, items, type) {
  var itemsWithScore = [];

  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    var score;

    if (type === 'folders') {
      score = this.calculateFolderScore(item, query);
    } else {
      score = this.calculateBookmarkScore(item, query);
    }

    // 只添加有匹配分数的项目（分数大于0）
    if (score > 0) {
      itemsWithScore.push(cloneItemWithScore(item, score, type));
    }
  }

  // 按分数降序排序
  itemsWithScore.sort(function (a, b) {
    return b.score - a.score;
  });

  return itemsWithScore;
};

/**
 * 计算匹配分数
 * @param {string} folderName - 文件夹名称
 * @param {string} query - 搜索关键词
 * @returns {number} 匹配分数 (0-1)
 */
SearchEngine.prototype.calculateScore = function (folderName, query) {
  // 使用全局帮助函数
  return window.SMART_BOOKMARK_HELPERS.calculateSearchScore(folderName, query);
};

/**
 * 计算单个关键词的文件夹匹配分数（标题 + 标签）
 */
SearchEngine.prototype.calculateSingleKeywordFolderScore = function (title, tags, keyword) {
  var titleScore = 0;
  if (title === keyword) {
    titleScore = 1;
  } else if (title.indexOf(keyword) === 0) {
    titleScore = 0.8;
  } else if (title.indexOf(keyword) > -1) {
    titleScore = 0.5;
  }

  var tagScore = 0;
  if (tags && Array.isArray(tags)) {
    for (var t = 0; t < tags.length; t++) {
      if (typeof tags[t] !== 'string') continue;
      var tag = tags[t].toLowerCase();
      if (tag === keyword) {
        tagScore = Math.max(tagScore, 0.7);
      } else if (tag.indexOf(keyword) === 0) {
        tagScore = Math.max(tagScore, 0.55);
      } else if (tag.indexOf(keyword) > -1) {
        tagScore = Math.max(tagScore, 0.4);
      }
    }
  }

  return Math.max(titleScore, tagScore);
};

/**
 * 计算文件夹匹配分数（标题 + 标签，支持多关键词）
 * @param {Object} folder - 文件夹对象
 * @param {string} query - 搜索关键词
 * @returns {number} 匹配分数 (0-1)
 */
SearchEngine.prototype.calculateFolderScore = function (folder, query) {
  if (!folder || !query) return 0;

  var title = folder.title ? folder.title.toLowerCase() : '';
  var searchTerm = query.toLowerCase().trim();
  if (!searchTerm) return 1;

  var keywords = searchTerm.split(/\s+/).filter(function (k) { return k.length > 0; });
  if (keywords.length === 0) return 1;

  var tags = folder.tags || [];
  var total = 0;
  for (var i = 0; i < keywords.length; i++) {
    var score = this.calculateSingleKeywordFolderScore(title, tags, keywords[i]);
    if (score === 0) return 0;
    total += score;
  }
  return total / keywords.length;
};

/**
 * 合并搜索结果并去重
 * @param {Array} indexedResults - 索引搜索结果
 * @param {Array} fallbackResults - 回退搜索结果
 * @returns {Array} 合并后的搜索结果
 */
SearchEngine.prototype.combineSearchResults = function (indexedResults, fallbackResults) {
  var resultsMap = new Map();
  var results = [];

  // 添加索引搜索结果（优先级更高）
  for (var i = 0; i < indexedResults.length; i++) {
    var item = indexedResults[i];
    if (item.id) {
      resultsMap.set(item.id, item);
    }
  }

  // 添加回退搜索结果，但只添加不重复的项目
  for (var j = 0; j < fallbackResults.length; j++) {
    var item = fallbackResults[j];
    if (item.id && !resultsMap.has(item.id)) {
      resultsMap.set(item.id, item);
    } else if (item.id && resultsMap.has(item.id)) {
      // 如果项目已存在，选择分数更高的
      var existingItem = resultsMap.get(item.id);
      if (item.score > existingItem.score) {
        resultsMap.set(item.id, item);
      }
    }
  }

  // 转换为数组并按分数排序
  results = Array.from(resultsMap.values());
  results.sort(function (a, b) {
    return b.score - a.score;
  });

  return results;
};

/**
 * 清除索引
 */
SearchEngine.prototype.clearIndexes = function () {
  // 先递增代次，使正在进行中的异步分块任务检测到代次变化后自动停止
  this._buildGeneration++;
  this.folderIndex._buildGeneration++;
  this.bookmarkIndex._buildGeneration++;
  this.folderIndex = new SearchIndex();
  this.bookmarkIndex = new SearchIndex();
  this.indexBuilt = false;
};

/**
 * 计算书签匹配分数
 * @param {Object} bookmark - 书签对象
 * @param {string} query - 搜索关键词
 * @returns {number} 匹配分数 (0-1)
 */
SearchEngine.prototype.calculateBookmarkScore = function (bookmark, query) {
  if (!bookmark || !query) return 0;

  var title = bookmark.title ? bookmark.title.toLowerCase() : '';
  var url = bookmark.url ? bookmark.url.toLowerCase() : '';
  var searchTerm = query.toLowerCase().trim();

  // 如果搜索词为空，返回最高分数
  if (!searchTerm) return 1;

  // 支持多关键词搜索：按空格拆分
  var keywords = searchTerm.split(/\s+/).filter(function (k) { return k.length > 0; });

  // 如果没有有效关键词，返回最高分数
  if (keywords.length === 0) return 1;

  // 计算每个关键词的分数
  var scores = [];
  for (var i = 0; i < keywords.length; i++) {
    var keyword = keywords[i];
    var tags = bookmark.tags || [];
    var score = this.calculateSingleKeywordBookmarkScore(title, url, tags, keyword);

    // 如果任意一个关键词完全不匹配，返回0
    if (score === 0) return 0;

    scores.push(score);
  }

  // 返回所有关键词分数的平均值
  var total = 0;
  for (var j = 0; j < scores.length; j++) {
    total += scores[j];
  }
  return total / scores.length;
};

/**
 * 计算单个关键词的书签匹配分数
 * @param {string} title - 书签标题（小写）
 * @param {string} url - 书签URL（小写）
 * @param {string} keyword - 单个关键词（小写）
 * @returns {number} 匹配分数 (0-1)
 */
SearchEngine.prototype.calculateSingleKeywordBookmarkScore = function (title, url, tags, keyword) {
  // 计算标题匹配分数
  var titleScore = 0;
  if (title === keyword) {
    titleScore = 1; // 完全匹配
  } else if (title.indexOf(keyword) === 0) {
    titleScore = 0.8; // 前缀匹配
  } else if (title.indexOf(keyword) > -1) {
    titleScore = 0.5; // 包含匹配
  }

  // 计算标签匹配分数
  var tagScore = 0;
  if (tags && Array.isArray(tags)) {
    for (var t = 0; t < tags.length; t++) {
      if (typeof tags[t] !== 'string') continue;
      var tag = tags[t].toLowerCase();
      if (tag === keyword) {
        tagScore = Math.max(tagScore, 0.7);
      } else if (tag.indexOf(keyword) === 0) {
        tagScore = Math.max(tagScore, 0.55);
      } else if (tag.indexOf(keyword) > -1) {
        tagScore = Math.max(tagScore, 0.4);
      }
    }
  }

  // 计算URL匹配分数
  var urlScore = 0;
  if (url.indexOf(keyword) > -1) {
    urlScore = 0.3;
  }

  // 综合分数：标题 > 标签 > URL
  return Math.max(titleScore, tagScore, urlScore * 0.5);
};

/**
 * 同时搜索书签和文件夹
 * @param {string} query - 搜索词
 * @param {Array} bookmarks - 所有书签
 * @param {Array} folders - 所有文件夹
 * @returns {Array} 混合结果，每项带有 itemType 属性
 */
SearchEngine.prototype.searchAll = function (query, bookmarks, folders) {
  var bookmarkResults = this.searchBookmarks(query, bookmarks);
  var folderResults = this.search(query, folders);

  // 标记类型
  var taggedBookmarks = [];
  for (var i = 0; i < bookmarkResults.length; i++) {
    var b = bookmarkResults[i];
    taggedBookmarks.push({
      id: b.id,
      title: b.title,
      url: b.url,
      parentId: b.parentId,
      score: b.score,
      tags: b.tags || [],
      itemType: 'bookmark'
    });
  }

  var taggedFolders = [];
  for (var j = 0; j < folderResults.length; j++) {
    var f = folderResults[j];
    taggedFolders.push({
      id: f.id,
      title: f.title,
      parentId: f.parentId,
      bookmarkCount: f.bookmarkCount,
      subFolderCount: f.subFolderCount,
      score: f.score,
      tags: f.tags || [],
      itemType: 'folder'
    });
  }

  // 合并结果：文件夹在前，书签在后，各自按分数排序
  var combined = taggedFolders.concat(taggedBookmarks);

  return combined;
};

// 将类附加到全局window对象
window.SearchEngine = SearchEngine;