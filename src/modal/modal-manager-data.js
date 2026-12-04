// Modal Manager Data - Smart Bookmark Extension

ModalManager.prototype.isCurrentDataLoad = function (loadGeneration) {
  return loadGeneration === this.dataLoadGeneration;
};

ModalManager.prototype.setConfirmButtonDisabled = function (disabled) {
  var root = typeof this.getRoot === 'function' ? this.getRoot() : null;
  var confirmBtn = root && typeof root.getElementById === 'function'
    ? root.getElementById('smart-bookmark-confirm')
    : null;
  if (confirmBtn) {
    confirmBtn.disabled = !!disabled;
  }
};

ModalManager.prototype.loadFolders = function () {
  var self = this;
  var startTime = performance.now();
  var loadGeneration = ++this.dataLoadGeneration;

  // 进入加载状态：标记加载中、清空旧选中并禁用确认按钮，避免向旧目录误提交
  this.isFolderListLoading = true;
  this.clearKeyboardSelection();
  this.setConfirmButtonDisabled(true);

  // 显示加载状态
  this.uiManager.showLoadingState('folders');

  return window.SMART_BOOKMARK_API.getAllFolders()
    .then(function (folders) {
      if (!self.isCurrentDataLoad(loadGeneration)) return;
      if (!folders || !Array.isArray(folders)) {
        throw new Error('Invalid folders data received');
      }

      var loadedFolders = folders.slice();

      // 附着标签数据（确保标签已加载）
      var attachFolderTags = function (targetFolders) {
        if (window.SMART_BOOKMARK_TAGS) {
          for (var ti = 0; ti < targetFolders.length; ti++) {
            targetFolders[ti].tags = window.SMART_BOOKMARK_TAGS.getTagsForItem('folders', targetFolders[ti].id);
          }
        }
      };

      var ensureTagsLoaded = Promise.resolve();
      if (window.SMART_BOOKMARK_TAGS && !window.SMART_BOOKMARK_TAGS.hasLoaded()) {
        ensureTagsLoaded = window.SMART_BOOKMARK_TAGS.loadTags();
      }

      return Promise.resolve(ensureTagsLoaded).then(function () {
        if (!self.isCurrentDataLoad(loadGeneration)) return;
        attachFolderTags(loadedFolders);
        self.allFolders = loadedFolders;
        self._folderDataReadyForTagPrune = true;
        if (self.uiManager && typeof self.uiManager.updateTagFilterTabs === 'function') {
          var folderModeTags = (typeof self.getAvailableFilterTags === 'function')
            ? self.getAvailableFilterTags()
            : (window.SMART_BOOKMARK_TAGS ? window.SMART_BOOKMARK_TAGS.getAllTags() : []);
          self.uiManager.updateTagFilterTabs(folderModeTags, self.currentTagFilter);
        }
        if (typeof self.refreshFilterBarState === 'function') {
          self.refreshFilterBarState();
        }
        return self.maybePruneOrphanTags();
      }).then(function () {
        if (!self.isCurrentDataLoad(loadGeneration)) return;
        if (loadedFolders.length === 0) {
          self.isFolderListLoading = false;
          if (self.shouldApplyFolderLoadUi(loadGeneration)) {
            self.clearKeyboardSelection();
            self.setConfirmButtonDisabled(true);
            self.uiManager.showEmptyState('folders');
          }
          return;
        }

        return self.prepareFoldersForDisplay(loadedFolders, loadGeneration);
      });
    })
    .then(function (sortedFolders) {
      if (!sortedFolders || !self.isCurrentDataLoad(loadGeneration)) return;

      self.isFolderListLoading = false;

      // 将默认排序结果作为文件夹主数据源，统一后续空查询展示顺序
      self.allFolders = sortedFolders.slice();
      self.filteredFolders = self.getDefaultFolderResults();

      // 先失效旧索引再在空闲时重建，防止重建完成前的搜索命中旧数据
      if (self.searchEngine && typeof self.searchEngine.clearIndexes === 'function') {
        self.searchEngine.clearIndexes();
      }
      self.scheduleBuildIndexes();

      if (!self.shouldApplyFolderLoadUi(loadGeneration)) return;

      // 若当前搜索框有查询词，按最新数据重跑搜索，避免覆盖用户搜索结果
      var folderSearchInput = self.getRoot().getElementById(window.SMART_BOOKMARK_CONSTANTS.SEARCH_INPUT_ID);
      var activeFolderQuery = folderSearchInput ? (folderSearchInput.value || '').trim() : '';
      if (activeFolderQuery && typeof self.handleSearch === 'function') {
        self.handleSearch(activeFolderQuery);
        return;
      }

      // 更新键盘管理器的当前项目
      self.keyboardManager.setCurrentItems(self.filteredFolders);

      // 更新显示
      self.updateFolderList();

      // 修复Bug 2: 切换模式时默认选中第一个项目
      if (self.filteredFolders.length > 0) {
        self.keyboardManager.setSelectedIndex(0);
      }

      // 进入模式不自动选中，只有搜索后才默认选中

      var endTime = performance.now();
      // console.log('Load folders took ' + (endTime - startTime) + ' milliseconds');
    })
    .catch(function (error) {
      console.error('Failed to load folders:', error);
      if (self.isCurrentDataLoad(loadGeneration)) {
        self.isFolderListLoading = false;
      }
      if (self.shouldApplyFolderLoadUi(loadGeneration)) {
        self.clearKeyboardSelection();
        self.setConfirmButtonDisabled(true);
        self.handleLoadError('folders', error);
      }
    });
};

/**
 * 加载书签数据
 */

ModalManager.prototype.loadBookmarks = function (options) {
  options = options || {};
  var self = this;
  var startTime = performance.now();
  var loadGeneration = ++this.dataLoadGeneration;

  var navGeneration = this.folderNavGeneration;

  // 文件夹刷新保留现有列表，数据就绪后再原位更新。
  if (!this.isInFolderView) {
    this.clearKeyboardSelection();
    this.uiManager.showLoadingState('bookmarks');
  }

  // 首次进入如果还未加载过文件夹，为书签面包屑预取文件夹信息
  var foldersPromise;
  if (options.refreshFolders || this.isInFolderView ||
    (!this.foldersPrefetched && (!this.allFolders || this.allFolders.length === 0))) {
    foldersPromise = window.SMART_BOOKMARK_API.getAllFolders()
      .then(function (folders) {
        if (!self.isCurrentDataLoad(loadGeneration)) return;
        if (folders && Array.isArray(folders)) {
          self._folderDataReadyForTagPrune = true;
          self.foldersPrefetched = true;
          return self.prepareFoldersForDisplay(folders, loadGeneration);
        }
      })
      .catch(function () { /* 忽略预取失败，不影响书签加载 */ });
  } else {
    foldersPromise = Promise.resolve();
  }

  return Promise.resolve(foldersPromise)
    .then(function () {
      if (!self.isCurrentDataLoad(loadGeneration)) return;
      return window.SMART_BOOKMARK_API.getAllBookmarks();
    })
    .then(function (bookmarks) {
      if (!self.isCurrentDataLoad(loadGeneration)) return;
      if (!bookmarks || !Array.isArray(bookmarks)) {
        throw new Error('Invalid bookmarks data received');
      }

      // 过滤浏览器内部/特殊协议书签（如 edge://、chrome://、about: 等）
      // 这些链接通常无法在当前上下文打开，也不应出现在扩展列表中
      var visibleBookmarks = [];
      var pruneBookmarkIds = [];
      for (var bi = 0; bi < bookmarks.length; bi++) {
        var bm = bookmarks[bi];
        if (!bm || !bm.url) continue;
        if (bm.id) pruneBookmarkIds.push(bm.id);
        if (typeof self.isSpecialUrl === 'function' && self.isSpecialUrl(bm.url)) {
          continue;
        }
        visibleBookmarks.push(bm);
      }

      self._pruneBookmarkIds = pruneBookmarkIds;
      self.allBookmarks = visibleBookmarks;

      // 构建 parentId → 书签索引（供 enterFolder O(1) 查找）
      self.buildBookmarkParentMap();

      // 附着标签数据（确保标签已加载）
      var attachBookmarkTags = function () {
        if (window.SMART_BOOKMARK_TAGS) {
          for (var ti = 0; ti < self.allBookmarks.length; ti++) {
            self.allBookmarks[ti].tags = window.SMART_BOOKMARK_TAGS.getTagsForItem('bookmarks', self.allBookmarks[ti].id);
          }
        }
      };
      var attachFolderTags = function () {
        if (window.SMART_BOOKMARK_TAGS) {
          for (var fi = 0; fi < self.allFolders.length; fi++) {
            self.allFolders[fi].tags = window.SMART_BOOKMARK_TAGS.getTagsForItem('folders', self.allFolders[fi].id);
          }
        }
      };

      var ensureTagsLoaded = Promise.resolve();
      if (window.SMART_BOOKMARK_TAGS && !window.SMART_BOOKMARK_TAGS.hasLoaded()) {
        ensureTagsLoaded = window.SMART_BOOKMARK_TAGS.loadTags();
      }

      return Promise.resolve(ensureTagsLoaded).then(function () {
        if (!self.isCurrentDataLoad(loadGeneration)) return;
        attachBookmarkTags();
        attachFolderTags();
        self._bookmarkDataReadyForTagPrune = true;
        if (self.uiManager && typeof self.uiManager.updateTagFilterTabs === 'function') {
          var bookmarkModeTags = (typeof self.getAvailableFilterTags === 'function')
            ? self.getAvailableFilterTags()
            : (window.SMART_BOOKMARK_TAGS ? window.SMART_BOOKMARK_TAGS.getAllTags() : []);
          self.uiManager.updateTagFilterTabs(bookmarkModeTags, self.currentTagFilter);
        }
        if (typeof self.refreshFilterBarState === 'function') {
          self.refreshFilterBarState();
        }
        return self.maybePruneOrphanTags();
      }).then(function () {
        if (!self.isCurrentDataLoad(loadGeneration)) return;
        self.clearBreadcrumbCache();
        if (self.searchEngine && typeof self.searchEngine.clearIndexes === 'function') {
          self.searchEngine.clearIndexes();
        }
        self.scheduleBuildIndexes();

        // 刷新期间可能已进入其他文件夹、返回搜索或切换模式。
        if (!self.shouldApplyBookmarkLoadUi(loadGeneration, navGeneration)) return;

        if (self.isInFolderView) {
          return self.enterFolder(self.currentFolderId, self.currentFolderTitle, {
            skipHistoryPush: true,
            preserveFilters: true
          });
        }

        if (self.allBookmarks.length === 0) {
          self.filteredBookmarks = [];
          self.clearKeyboardSelection();
          self.uiManager.showEmptyState('bookmarks');
          return;
        }

        // 若当前搜索框有查询词，按最新数据重跑搜索，避免用全量结果覆盖搜索视图
        var bookmarkSearchInput = self.getRoot().getElementById(window.SMART_BOOKMARK_CONSTANTS.SEARCH_INPUT_ID);
        var activeBookmarkQuery = bookmarkSearchInput ? (bookmarkSearchInput.value || '').trim() : '';
        if (activeBookmarkQuery && typeof self.handleSearch === 'function') {
          self.handleSearch(activeBookmarkQuery);
          return;
        }

        self.filteredBookmarks = self.searchEngine.searchAll('', self.allBookmarks, self.allFolders);

        // 更新键盘管理器的当前项目
        self.keyboardManager.setCurrentItems(self.filteredBookmarks);

        // 更新显示
        self.updateBookmarkList();

        // 修复Bug 1: 默认打开时选中第一个项目
        if (self.filteredBookmarks.length > 0) {
          self.keyboardManager.setSelectedIndex(0);
        }

        // 进入模式不自动选中，只有搜索后才默认选中

        var endTime = performance.now();
        // console.log('Load bookmarks took ' + (endTime - startTime) + ' milliseconds');
      });
    })
    .catch(function (error) {
      console.error('Failed to load bookmarks:', error);
      if (self.shouldApplyBookmarkLoadUi(loadGeneration, navGeneration)) {
        self.handleLoadError('bookmarks', error);
      }
    });
};

ModalManager.prototype.clearKeyboardSelection = function () {
  if (!this.keyboardManager) return;
  this.keyboardManager.setCurrentItems([]);
  this.keyboardManager.setSelectedIndex(-1);
};

ModalManager.prototype.shouldApplyBookmarkLoadUi = function (loadGeneration, navGeneration) {
  if (loadGeneration !== this.dataLoadGeneration) return false;
  if (!this.uiManager || !this.uiManager.isModalVisible) return false;
  if (this.uiManager.currentMode !== window.SMART_BOOKMARK_CONSTANTS.MODE_BOOKMARK_SEARCH) return false;
  if (navGeneration !== this.folderNavGeneration) return false;
  return true;
};

ModalManager.prototype.shouldApplyFolderLoadUi = function (loadGeneration) {
  if (loadGeneration !== this.dataLoadGeneration) return false;
  if (!this.uiManager || !this.uiManager.isModalVisible) return false;
  if (this.uiManager.currentMode !== window.SMART_BOOKMARK_CONSTANTS.MODE_FOLDER_SELECT) return false;
  return true;
};

/**
 * 在书签与文件夹都就绪后清理孤儿标签，避免单侧触发误删
 * @returns {Promise<void>}
 */
ModalManager.prototype.maybePruneOrphanTags = function () {
  if (!window.SMART_BOOKMARK_TAGS) return Promise.resolve();
  if (!window.SMART_BOOKMARK_TAGS.hasLoaded()) return Promise.resolve();
  if (!this._folderDataReadyForTagPrune || !this._bookmarkDataReadyForTagPrune) return Promise.resolve();

  var validBmIds = [];
  if (this._pruneBookmarkIds && this._pruneBookmarkIds.length > 0) {
    validBmIds = this._pruneBookmarkIds.slice();
  } else {
    for (var bi = 0; bi < this.allBookmarks.length; bi++) {
      if (this.allBookmarks[bi] && this.allBookmarks[bi].id) {
        validBmIds.push(this.allBookmarks[bi].id);
      }
    }
  }

  var validFdIds = [];
  for (var fi = 0; fi < this.allFolders.length; fi++) {
    if (this.allFolders[fi] && this.allFolders[fi].id) {
      validFdIds.push(this.allFolders[fi].id);
    }
  }

  return window.SMART_BOOKMARK_TAGS.pruneOrphanTags(validBmIds, validFdIds);
};

/**
 * 处理加载错误
 * @param {string} type - 数据类型 ('folders' 或 'bookmarks')
 * @param {Error} error - 错误对象
 */

ModalManager.prototype.handleLoadError = function (type, error) {
  var t = this.languageManager ? this.languageManager.t.bind(this.languageManager) : function (key) { return key; };
  var errorMessage = t(type === 'folders' ? 'loadFoldersFailed' : 'loadBookmarksFailed');
  var showPermissionButton = false;

  if (error.message.includes('not available')) {
    errorMessage = t('bookmarkFeatureUnavailable');
  } else if (error.message.includes('Bookmarks permission not granted')) {
    errorMessage = t('bookmarksPermissionRequiredMessage');
    showPermissionButton = true;
  } else if (error.message.includes('No bookmark tree found')) {
    errorMessage = t(type === 'folders' ? 'noFoldersFound' : 'noBookmarksFound');
  } else if (error.message.includes('Invalid data')) {
    errorMessage = t('bookmarkDataInvalid');
  }

  this.uiManager.showErrorState(type, errorMessage, showPermissionButton);
  window.SMART_BOOKMARK_HELPERS.showToast(errorMessage, true);

  // 如果显示了权限按钮，绑定事件
  if (showPermissionButton) {
    this.bindPermissionRequestButton(type);
  }
};

/**
 * 绑定权限请求按钮事件
 * @param {string} type - 数据类型
 */

ModalManager.prototype.bindPermissionRequestButton = function (type) {
  var self = this;
  var buttonId = 'smart-bookmark-request-permission-' + type;
  var permissionBtn = this.getRoot().getElementById(buttonId);

  if (permissionBtn) {
    this.uiManager.addEventListener(permissionBtn, 'click', function () {
      self.handlePermissionRequest();
    });
  }
};

/**
 * 处理权限请求
 */

ModalManager.prototype.handlePermissionRequest = function () {
  var self = this;

  window.SMART_BOOKMARK_API.requestBookmarksPermission()
    .then(function (granted) {
      if (granted) {
        window.SMART_BOOKMARK_HELPERS.showToast(self.languageManager.t('permissionReloading'));
        // 重新加载数据
      if (self.uiManager.currentMode === window.SMART_BOOKMARK_CONSTANTS.MODE_FOLDER_SELECT) {
          self.loadFolders();
        } else {
          self.loadBookmarks();
        }
      } else {
        window.SMART_BOOKMARK_HELPERS.showToast(self.languageManager.t('permissionFailed'), true);
      }
    })
    .catch(function (error) {
      console.error('Error requesting bookmarks permission:', error);
      window.SMART_BOOKMARK_HELPERS.showToast(self.languageManager.t('permissionRequestFailed'), true);
    });
};

/**
 * 进入文件夹，显示其中的书签和子文件夹
 * @param {string} folderId - 文件夹ID
 * @param {string} folderTitle - 文件夹标题
 */

ModalManager.prototype.buildFolderIdMap = function () {
  try {
    this.folderById = new Map();
    this.folderChildrenByParent = new Map(); // parentId → [folder, ...]
    for (var i = 0; i < (this.allFolders || []).length; i++) {
      var f = this.allFolders[i];
      if (f && f.id) {
        this.folderById.set(f.id, f);
        // 构建 parentId → children 索引
        if (f.parentId) {
          if (!this.folderChildrenByParent.has(f.parentId)) {
            this.folderChildrenByParent.set(f.parentId, []);
          }
          this.folderChildrenByParent.get(f.parentId).push(f);
        }
      }
    }
  } catch (e) {
    // 忽略
  }
};

/**
 * 统一准备文件夹数据：补活跃度、排序，并重建本地索引
 * @param {Array} folders
 * @returns {Promise<Array>}
 */
ModalManager.prototype.prepareFoldersForDisplay = function (folders, expectedLoadGeneration) {
  var self = this;
  var folderList = Array.isArray(folders) ? folders.slice() : [];
  var isStale = function () {
    return typeof expectedLoadGeneration === 'number' && !self.isCurrentDataLoad(expectedLoadGeneration);
  };

  if (folderList.length === 0) {
    if (isStale()) return Promise.resolve(null);
    self.allFolders = [];
    self.buildFolderIdMap();
    self.clearBreadcrumbCache();
    return Promise.resolve([]);
  }

  return window.SMART_BOOKMARK_SORTING.updateFolderActivity(folderList)
    .then(function (foldersWithActivity) {
      if (isStale()) return null;
      return window.SMART_BOOKMARK_SORTING.sortByActivity(foldersWithActivity);
    })
    .then(function (sortedFolders) {
      if (!sortedFolders || isStale()) return null;
      self.allFolders = sortedFolders.slice();
      self.buildFolderIdMap();
      self.clearBreadcrumbCache();
      return self.allFolders;
    })
    .catch(function (error) {
      if (isStale()) return null;
      console.warn('Failed to prepare sorted folders, falling back to original order:', error);
      self.allFolders = folderList.slice();
      self.buildFolderIdMap();
      self.clearBreadcrumbCache();
      return self.allFolders;
    });
};

/**
 * 构建书签 parentId → [bookmark, ...] 索引（书签数据加载后调用）
 */
ModalManager.prototype.buildBookmarkParentMap = function () {
  try {
    this.bookmarkChildrenByParent = new Map();
    for (var i = 0; i < (this.allBookmarks || []).length; i++) {
      var bm = this.allBookmarks[i];
      if (bm && bm.id && bm.parentId) {
        if (!this.bookmarkChildrenByParent.has(bm.parentId)) {
          this.bookmarkChildrenByParent.set(bm.parentId, []);
        }
        this.bookmarkChildrenByParent.get(bm.parentId).push(bm);
      }
    }
  } catch (e) {
    // 忽略
  }
};

/**
 * 从本地索引获取子文件夹（O(1)），带 subFolderCount 计算
 * @param {string} folderId
 * @returns {Array|null} 子文件夹列表，索引不可用时返回 null
 */
ModalManager.prototype.getLocalSubFolders = function (folderId) {
  if (!this.folderChildrenByParent) return null;
  var children = this.folderChildrenByParent.get(folderId) || [];
  // 补充每个子文件夹的 subFolderCount
  for (var i = 0; i < children.length; i++) {
    var sub = children[i];
    if (typeof sub.subFolderCount === 'undefined') {
      sub.subFolderCount = (this.folderChildrenByParent.get(sub.id) || []).length;
    }
  }
  return children;
};

/**
 * 从本地索引获取文件夹内书签（O(1)）
 * @param {string} folderId
 * @returns {Array|null} 书签列表，索引不可用时返回 null
 */
ModalManager.prototype.getLocalBookmarksByFolder = function (folderId) {
  if (!this.bookmarkChildrenByParent) return null;
  return this.bookmarkChildrenByParent.get(folderId) || [];
};

/**
 * 仅刷新文件夹数据与 parentId 索引（不触发列表 UI 切换）
 * 用于书签模式下接收外部变更后保持 enterFolder 导航数据新鲜
 * @returns {Promise<void>}
 */
ModalManager.prototype.refreshFoldersForNavigation = function () {
  var self = this;
  if (!window.SMART_BOOKMARK_API || typeof window.SMART_BOOKMARK_API.getAllFolders !== 'function') {
    return Promise.resolve();
  }

  return window.SMART_BOOKMARK_API.getAllFolders()
    .then(function (folders) {
      if (!folders || !Array.isArray(folders)) return;

      self.allFolders = folders;

      // 若标签已加载，补齐文件夹标签，保持过滤与显示一致
      if (window.SMART_BOOKMARK_TAGS && window.SMART_BOOKMARK_TAGS.hasLoaded()) {
        for (var i = 0; i < self.allFolders.length; i++) {
          self.allFolders[i].tags = window.SMART_BOOKMARK_TAGS.getTagsForItem('folders', self.allFolders[i].id);
        }
      }

      return self.prepareFoldersForDisplay(self.allFolders);
    })
    .catch(function () {
      // 忽略导航索引刷新失败，不影响主流程
    });
};

/**
 * 切换下拉菜单显示状态
 * @param {string} dropdownId - 下拉菜单ID
 */
