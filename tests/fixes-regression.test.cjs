const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function loadScripts(context, files) {
  for (const rel of files) {
    vm.runInContext(fs.readFileSync(path.join(root, rel), 'utf8'), context, { filename: rel });
  }
}

test('folder-select handleConfirm works after selected folder scrolls out of virtual DOM', async () => {
  const created = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    performance,
    Promise,
    Map,
    URL,
    setTimeout(fn) { fn(); },
    requestAnimationFrame(fn) { fn(); },
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        MODE_FOLDER_SELECT: 'folder-select',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_HELPERS: {
        normalizeUrl: u => u,
        showToast() {}
      },
      SMART_BOOKMARK_API: {
        getAllBookmarks: async () => [],
        createBookmark: async (folderId, title, url) => {
          created.push({ folderId, title, url });
          return { id: 'new-bm', parentId: folderId, title, url };
        }
      }
    }
  });

  loadScripts(context, [
    'src/modal/modal-manager-core.js',
    'src/modal/modal-manager-navigation.js'
  ]);

  const m = Object.create(context.ModalManager.prototype);
  Object.assign(m, {
    uiManager: { currentMode: 'folder-select', isModalVisible: true },
    currentPageInfo: { title: 'Example', url: 'https://example.com' },
    isDuplicateCheckInProgress: false,
    isDuplicateDialogOpen: false,
    languageManager: { t: k => k },
    keyboardManager: {
      getSelectedItem: () => ({ id: 'folder-0', title: 'Top Folder' })
    },
    // Simulate virtual scroller having unmounted the .active DOM node after scrolling away
    getRoot: () => ({
      querySelector: () => null,
      getElementById: () => null
    }),
    openTagEditorAfterCreate() {},
    hide() {}
  });

  m.handleConfirm();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(created.length, 1);
  assert.deepEqual(created[0], {
    folderId: 'folder-0',
    title: 'Example',
    url: 'https://example.com'
  });
});

test('selectBookmark and handleConfirm open bookmarks with noopener,noreferrer', () => {
  const opened = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    URL,
    window: {
      open(url, target, features) {
        opened.push({ url, target, features });
      },
      SMART_BOOKMARK_CONSTANTS: {
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_HELPERS: { showToast() {} }
    }
  });
  context.window.window = context.window;

  loadScripts(context, [
    'src/modal/modal-manager-core.js',
    'src/modal/modal-manager-navigation.js'
  ]);

  const m = Object.create(context.ModalManager.prototype);
  Object.assign(m, {
    uiManager: { currentMode: 'bookmark-search', isModalVisible: true },
    languageManager: { t: k => k },
    keyboardManager: {
      getSelectedItem: () => ({ id: 'b2', url: 'https://kb.example.com', itemType: 'bookmark' })
    },
    getRoot: () => ({ getElementById: () => ({ value: '' }) }),
    hide() {}
  });

  m.selectBookmark({
    getAttribute(attr) {
      if (attr === 'data-bookmark-url') return 'https://mouse.example.com';
      if (attr === 'data-bookmark-id') return 'b1';
      return null;
    }
  });
  m.handleConfirm();

  assert.deepEqual(opened, [
    { url: 'https://mouse.example.com', target: '_blank', features: 'noopener,noreferrer' },
    { url: 'https://kb.example.com', target: '_blank', features: 'noopener,noreferrer' }
  ]);
});

test('loadBookmarks preserves active search query after background refresh', async () => {
  const input = { value: 'react' };
  const searched = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    performance,
    Promise,
    Map,
    URL,
    setTimeout() {},
    requestAnimationFrame() {},
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        MODE_FOLDER_SELECT: 'folder-select',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_API: {
        getAllFolders: async () => [{ id: 'f1', title: 'Docs' }],
        getAllBookmarks: async () => [
          { id: 'b1', parentId: 'f1', title: 'React Docs', url: 'https://react.dev' },
          { id: 'b2', parentId: 'f1', title: 'Vue Docs', url: 'https://vuejs.org' }
        ]
      },
      SMART_BOOKMARK_SORTING: { updateFolderActivity: async x => x, sortByActivity: x => x }
    }
  });

  loadScripts(context, [
    'src/modal/modal-manager-core.js',
    'src/modal/modal-manager-data.js'
  ]);

  const m = Object.create(context.ModalManager.prototype);
  Object.assign(m, {
    dataLoadGeneration: 0,
    folderNavGeneration: 0,
    foldersPrefetched: true,
    allFolders: [{ id: 'f1', title: 'Docs' }],
    allBookmarks: [],
    filteredBookmarks: [],
    isInFolderView: false,
    uiManager: {
      isModalVisible: true,
      currentMode: 'bookmark-search',
      showLoadingState() {},
      showEmptyState() {}
    },
    keyboardManager: { setCurrentItems() {}, setSelectedIndex() {} },
    searchEngine: {
      clearIndexes() {},
      searchAll() { throw new Error('Should not overwrite active search with empty-query searchAll'); }
    },
    getRoot: () => ({ getElementById: () => input }),
    clearBreadcrumbCache() {},
    scheduleBuildIndexes() {},
    handleSearch(q) { searched.push(q); },
    updateBookmarkList() {}
  });

  await m.loadBookmarks({ refreshFolders: true });
  assert.deepEqual(searched, ['react']);
});

test('SearchEngine returns identical recall and scores before and after index build without mutating inputs', () => {
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    performance,
    Map,
    document: {},
    setTimeout(fn) { fn(); },
    window: {}
  });

  loadScripts(context, [
    'src/utils/helpers.js',
    'src/utils/search-engine.js'
  ]);

  const engine = new context.window.SearchEngine();
  const bookmarks = [
    { id: '1', title: 'zx title one', url: 'https://one.example.com', parentId: 'f1', tags: ['dev'] },
    { id: '2', title: 'zx title two', url: 'https://two.example.com', parentId: 'f1', tags: [] },
    { id: '3', title: 'zx title three', url: 'https://three.example.com', parentId: 'f1', tags: [] },
    { id: '4', title: 'Other Site', url: 'https://zx.example.com/tool', parentId: 'f1', tags: [] },
    { id: '5', title: 'React Docs Guide', url: 'https://react.dev/docs', parentId: 'f1', tags: ['frontend', 42] }
  ];
  const folders = [
    { id: 'f1', title: 'Frontend Work', parentId: '0', bookmarkCount: 5, subFolderCount: 0, tags: ['react'] }
  ];

  const beforeZx = engine.searchBookmarks('zx', bookmarks);
  const beforeMulti = engine.searchBookmarks('react docs', bookmarks);
  const beforeFolderMulti = engine.search('frontend react', folders);

  assert.equal(beforeZx.length, 4);
  assert.equal(bookmarks[0].score, undefined);
  assert.equal(folders[0].score, undefined);

  engine.buildIndexes(folders, bookmarks);
  assert.equal(engine.indexBuilt, true);

  const afterZx = engine.searchBookmarks('zx', bookmarks);
  const afterMulti = engine.searchBookmarks('react docs', bookmarks);
  const afterFolderMulti = engine.search('frontend react', folders);

  assert.deepEqual(
    afterZx.map(x => ({ id: x.id, score: x.score })),
    beforeZx.map(x => ({ id: x.id, score: x.score }))
  );
  assert.deepEqual(
    afterMulti.map(x => ({ id: x.id, score: x.score })),
    beforeMulti.map(x => ({ id: x.id, score: x.score }))
  );
  assert.deepEqual(
    afterFolderMulti.map(x => ({ id: x.id, score: x.score })),
    beforeFolderMulti.map(x => ({ id: x.id, score: x.score }))
  );

  // Empty query must also not mutate original objects
  const emptyResults = engine.searchBookmarks('', bookmarks);
  assert.equal(emptyResults.length, bookmarks.length);
  assert.equal(bookmarks[0].score, undefined);
});

test('KeyboardManager respects IME composition, preserves Home/End in search input, and keeps Tab modes distinct', () => {
  const searchInput = { value: 'hello world' };
  let activeElement = searchInput;
  const events = [];

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    document: {
      activeElement,
      addEventListener() {},
      removeEventListener() {}
    },
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        DEFAULT_MODE: 'bookmark-search',
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        MODE_FOLDER_SELECT: 'folder-select',
        SEARCH_INPUT_ID: 'search',
        MODAL_ID: 'modal'
      },
      getSmartBookmarkRoot: () => ({
        activeElement,
        getElementById: id => (id === 'search' ? searchInput : null)
      })
    }
  });

  loadScripts(context, ['src/components/keyboard-manager.js']);

  const km = new context.window.KeyboardManager();
  km.setModalVisible(true);
  km.setCurrentItems([{ id: '1' }, { id: '2' }]);
  km.setSelectedIndex(0);
  km.setCallbacks({
    onConfirm: () => events.push('confirm'),
    onModeToggle: () => events.push('toggle'),
    onFilterCycle: dir => events.push('filter:' + dir)
  });

  const makeEvent = (key, extra = {}) => {
    let prevented = false;
    return {
      key,
      isComposing: false,
      keyCode: 0,
      preventDefault() { prevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() {},
      get prevented() { return prevented; },
      ...extra
    };
  };

  // IME composition must not trigger Enter confirm
  const imeEnter = makeEvent('Enter', { isComposing: true });
  km.handleKeyDown(imeEnter);
  assert.equal(imeEnter.prevented, false);
  assert.deepEqual(events, []);

  // Home / End in searchInput must not be hijacked
  const homeInInput = makeEvent('Home');
  km.handleKeyDown(homeInInput);
  assert.equal(homeInInput.prevented, false);

  const endInInput = makeEvent('End');
  km.handleKeyDown(endInInput);
  assert.equal(endInInput.prevented, false);

  // Home / End outside searchInput navigates list
  activeElement = { tagName: 'DIV' };
  const endOutside = makeEvent('End');
  km.handleKeyDown(endOutside);
  assert.equal(endOutside.prevented, true);
  assert.equal(km.getSelectedIndex(), 1);

  // Tab in bookmark-search mode cycles filters
  const tabSearch = makeEvent('Tab');
  km.handleKeyDown(tabSearch);
  assert.deepEqual(events, ['filter:1']);
});

test('UIManager host keyboard guard stops bubble only while modal is visible', () => {
  const listeners = new Map();
  const host = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); }
  };

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    window: {
      SMART_BOOKMARK_CONSTANTS: { DEFAULT_MODE: 'bookmark-search' }
    }
  });
  loadScripts(context, ['src/components/ui-manager.js']);

  const ui = new context.window.UIManager();
  ui.hostElement = host;
  ui.bindHostKeyboardGuard();

  let stopped = false;
  const ev = { stopPropagation() { stopped = true; } };

  ui.isModalVisible = false;
  listeners.get('keydown')(ev);
  assert.equal(stopped, false);

  ui.isModalVisible = true;
  listeners.get('keydown')(ev);
  assert.equal(stopped, true);
});

test('QueryHistory preserves records across two tabs sharing chrome.storage.local', async () => {
  let stored = {};
  const changeListeners = [];

  function makeTabContext() {
    const context = vm.createContext({
      console: { log() {}, warn() {}, error() {} },
      Date,
      Promise,
      chrome: {
        runtime: {},
        storage: {
          local: {
            get(keys, cb) { cb(structuredClone(stored)); },
            set(data, cb) {
              const oldVal = stored.queryHistory;
              stored = { ...stored, ...structuredClone(data) };
              if (data.queryHistory !== undefined) {
                for (const fn of changeListeners) {
                  fn({ queryHistory: { oldValue: oldVal, newValue: structuredClone(stored.queryHistory) } }, 'local');
                }
              }
              cb && cb();
            }
          },
          onChanged: {
            addListener(fn) { changeListeners.push(fn); }
          }
        }
      },
      window: {}
    });
    loadScripts(context, ['src/utils/query-history.js']);
    return context.window.SMART_BOOKMARK_QUERY_HISTORY;
  }

  const tab1 = makeTabContext();
  const tab2 = makeTabContext();

  // Both tabs warm up their initial in-memory snapshots
  await tab1.getBoostScore('alpha', '1');
  await tab2.getBoostScore('beta', '2');

  // Even without relying on snapshot timing, sequential clicks across tabs must not lose earlier query
  await tab1.recordClick('alpha', '1');
  await tab2.recordClick('beta', '2');

  assert.ok(stored.queryHistory.alpha && stored.queryHistory.alpha['1']);
  assert.ok(stored.queryHistory.beta && stored.queryHistory.beta['2']);
  assert.equal(stored.queryHistory.alpha['1'].count, 1);
  assert.equal(stored.queryHistory.beta['2'].count, 1);
});

test('createBookmark does not retry deterministic failures and savePersistentCache handles rejections', async () => {
  let sendCount = 0;
  let setCalls = 0;
  const warnings = [];

  const context = vm.createContext({
    console: { log() {}, warn(msg) { warnings.push(msg); }, error() {} },
    Date,
    Promise,
    setTimeout(fn) { fn(); },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          sendCount++;
          cb({ error: 'Parent folder not found' });
        }
      },
      storage: {
        local: {
          set() {
            setCalls++;
            return Promise.reject(new Error('QUOTA_BYTES quota exceeded'));
          }
        }
      }
    },
    window: {}
  });

  loadScripts(context, ['src/utils/bookmark-api.js']);

  await assert.rejects(
    () => context.window.SMART_BOOKMARK_API.createBookmark('missing', 'Title', 'https://example.com'),
    /Parent folder not found/
  );
  assert.equal(sendCount, 1);

  context.window.SMART_BOOKMARK_API.savePersistentCache({ folders: [], bookmarks: [], version: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(setCalls, 1);
  assert.equal(warnings.length, 1);
});

test('background getBookmarks omits redundant children subtrees on extracted folders', async () => {
  let messageListener = null;
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Map,
    Set,
    Date,
    Promise,
    URL,
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { messageListener = fn; } },
        getURL: p => 'chrome-extension://test/' + p
      },
      tabs: {
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} }
      },
      action: { onClicked: { addListener() {} } },
      storage: { local: { get(keys, cb) { cb({ smartBookmarkLanguage: 'en' }); }, remove() {} } },
      bookmarks: {
        getTree(cb) {
          cb([{
            id: '0',
            title: '',
            children: [{
              id: '1',
              parentId: '0',
              title: 'Bookmarks Bar',
              children: [
                { id: '10', parentId: '1', title: 'Site', url: 'https://example.com' },
                { id: '2', parentId: '1', title: 'Sub', children: [{ id: '11', parentId: '2', title: 'Inner', url: 'https://inner.example.com' }] }
              ]
            }]
          }]);
        }
      }
    }
  });

  loadScripts(context, ['src/background.js']);

  const response = await new Promise(resolve => {
    messageListener({ action: 'getBookmarks' }, {}, resolve);
  });

  assert.equal(response.folders.length, 2);
  for (const folder of response.folders) {
    assert.equal('children' in folder, false);
  }
  assert.equal(response.folders[0].bookmarkCount, 1);
  assert.equal(response.folders[0].subFolderCount, 1);
});

test('preserveSelection keeps selection without scrolling back to top on pin/language refresh', () => {
  const scrollCalls = [];
  const selectedIndexes = [];
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        BOOKMARK_LIST_ID: 'bm-list',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_PINS: {
        applyMixedPinOrdering: items => [items[1], items[0]]
      }
    }
  });

  loadScripts(context, [
    'src/modal/modal-manager-core.js',
    'src/modal/modal-manager-render.js'
  ]);

  const m = Object.create(context.ModalManager.prototype);
  const items = [
    { id: 'b1', title: 'First', itemType: 'bookmark' },
    { id: 'b2', title: 'Second', itemType: 'bookmark' }
  ];
  let currentSelection = items[0];

  Object.assign(m, {
    filteredBookmarks: items,
    currentFilter: 'all',
    currentTagFilter: null,
    getRoot: () => ({
      getElementById(id) {
        if (id === 'bm-list') return { id: 'bm-list' };
        if (id === 'search') return { value: '' };
        return null;
      }
    }),
    uiManager: {},
    keyboardManager: {
      currentItems: items,
      getSelectedItem: () => currentSelection,
      setCurrentItems(next) { this.currentItems = next; },
      setSelectedIndex(idx, opts) {
        selectedIndexes.push({ idx, opts });
        if (!(opts && opts.scroll === false)) scrollCalls.push(idx);
      }
    },
    renderBookmarkListWithVirtualScroll(el, hasSearch, list) {
      this.keyboardManager.setCurrentItems(list);
    }
  });

  m.updateBookmarkList({ preserveSelection: true });

  // b1 moved from index 0 to index 1 after b2 was pinned; selection follows b1 without scrolling
  assert.equal(selectedIndexes.length, 1);
  assert.equal(selectedIndexes[0].idx, 1);
  assert.equal(selectedIndexes[0].opts.scroll, false);
  assert.deepEqual(scrollCalls, []);
});

test('folder-select handleConfirm is blocked while loadFolders is showing loading state', async () => {
  let resolveFolders;
  const foldersPromise = new Promise(resolve => { resolveFolders = resolve; });
  const created = [];
  const confirmBtn = { disabled: false };

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    performance,
    Promise,
    Map,
    URL,
    setTimeout(fn) { fn(); },
    requestAnimationFrame(fn) { fn(); },
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        MODE_FOLDER_SELECT: 'folder-select',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_HELPERS: {
        normalizeUrl: u => u,
        showToast() {}
      },
      SMART_BOOKMARK_SORTING: {
        updateFolderActivity: async x => x,
        sortByActivity: x => x
      },
      SMART_BOOKMARK_API: {
        getAllFolders: () => foldersPromise,
        getAllBookmarks: async () => [],
        createBookmark: async (folderId, title, url) => {
          created.push({ folderId, title, url });
          return { id: 'new-bm', parentId: folderId, title, url };
        }
      }
    }
  });

  loadScripts(context, [
    'src/modal/modal-manager-core.js',
    'src/modal/modal-manager-data.js',
    'src/modal/modal-manager-navigation.js'
  ]);

  const m = Object.create(context.ModalManager.prototype);
  let items = [{ id: 'old-folder', title: 'Old Folder' }];
  let selectedIndex = 0;

  Object.assign(m, {
    dataLoadGeneration: 0,
    folderNavGeneration: 0,
    isFolderListLoading: false,
    isDuplicateCheckInProgress: false,
    isDuplicateDialogOpen: false,
    allFolders: items,
    filteredFolders: items,
    breadcrumbCache: new Map(),
    currentPageInfo: { title: 'Page', url: 'https://example.com' },
    languageManager: { t: k => k },
    uiManager: {
      currentMode: 'folder-select',
      isModalVisible: true,
      showLoadingState() {},
      showEmptyState() {}
    },
    keyboardManager: {
      get currentItems() { return items; },
      setCurrentItems(next) { items = next; selectedIndex = -1; },
      setSelectedIndex(idx) { selectedIndex = idx; if (idx >= 0) confirmBtn.disabled = false; },
      getSelectedItem() { return selectedIndex >= 0 ? items[selectedIndex] : null; }
    },
    searchEngine: { clearIndexes() {} },
    getRoot: () => ({
      getElementById(id) {
        if (id === 'smart-bookmark-confirm') return confirmBtn;
        if (id === 'search') return { value: '' };
        return null;
      },
      querySelector: () => null
    }),
    scheduleBuildIndexes() {},
    updateFolderList() {},
    openTagEditorAfterCreate() {},
    hide() {}
  });

  // Start refresh -> loading state
  const pendingLoad = m.loadFolders();
  assert.equal(m.isFolderListLoading, true);
  assert.equal(confirmBtn.disabled, true);
  assert.equal(m.keyboardManager.getSelectedItem(), null);

  // Attempting to confirm while loading must NOT save to old folder
  m.handleConfirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(created.length, 0);

  // After refresh finishes, saving to the newly selected folder succeeds even when DOM is unmounted
  resolveFolders([{ id: 'new-folder', title: 'New Folder' }]);
  await pendingLoad;
  assert.equal(m.isFolderListLoading, false);
  assert.equal(m.keyboardManager.getSelectedItem().id, 'new-folder');

  m.handleConfirm();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(created.length, 1);
  assert.equal(created[0].folderId, 'new-folder');
});

test('older out-of-order refresh response does not overwrite newer allBookmarks or allFolders', async () => {
  const deferred = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
  };

  const bmReq1 = deferred();
  const bmReq2 = deferred();
  let bmCall = 0;

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    performance,
    Promise,
    Map,
    URL,
    setTimeout() {},
    requestAnimationFrame() {},
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        MODE_FOLDER_SELECT: 'folder-select',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_API: {
        getAllFolders: async () => [{ id: 'f1', title: 'Root' }],
        getAllBookmarks: () => (++bmCall === 1 ? bmReq1.promise : bmReq2.promise)
      },
      SMART_BOOKMARK_SORTING: { updateFolderActivity: async x => x, sortByActivity: x => x }
    }
  });

  loadScripts(context, [
    'src/modal/modal-manager-core.js',
    'src/modal/modal-manager-data.js'
  ]);

  const m = Object.create(context.ModalManager.prototype);
  Object.assign(m, {
    dataLoadGeneration: 0,
    folderNavGeneration: 0,
    foldersPrefetched: true,
    allFolders: [{ id: 'f1', title: 'Root' }],
    allBookmarks: [],
    filteredBookmarks: [],
    isInFolderView: false,
    breadcrumbCache: new Map(),
    uiManager: {
      isModalVisible: true,
      currentMode: 'bookmark-search',
      showLoadingState() {},
      showEmptyState() {}
    },
    keyboardManager: { setCurrentItems() {}, setSelectedIndex() {} },
    searchEngine: {
      clearIndexes() {},
      searchAll: (q, bms) => bms.map(b => ({ ...b, itemType: 'bookmark' }))
    },
    getRoot: () => ({ getElementById: () => ({ value: '' }) }),
    scheduleBuildIndexes() {},
    updateBookmarkList() {}
  });

  const p1 = m.loadBookmarks();
  // Let request #1 pass foldersPromise and enter getAllBookmarks() before request #2 begins
  await new Promise(resolve => setImmediate(resolve));
  const p2 = m.loadBookmarks();
  await new Promise(resolve => setImmediate(resolve));

  // Newer request resolves first
  bmReq2.resolve([{ id: 'new-1', parentId: 'f1', title: 'New', url: 'https://new.example.com' }]);
  await p2;
  assert.deepEqual(Array.from(m.allBookmarks, b => b.id), ['new-1']);

  // Stale request resolves last -> must NOT overwrite allBookmarks
  bmReq1.resolve([{ id: 'stale-1', parentId: 'f1', title: 'Stale', url: 'https://stale.example.com' }]);
  await p1;
  assert.deepEqual(Array.from(m.allBookmarks, b => b.id), ['new-1']);
});

test('QueryHistory preserves both records under true concurrent two-tab writes (same initial snapshot)', async () => {
  let stored = {};
  const changeListeners = [];
  const pendingGets = [];

  function makeConcurrentTab() {
    const context = vm.createContext({
      console: { log() {}, warn() {}, error() {} },
      Date,
      Promise,
      chrome: {
        runtime: {},
        storage: {
          local: {
            get(keys, cb) {
              // Defer first two reads so both tabs read the exact same snapshot concurrently
              if (pendingGets.length < 2) {
                pendingGets.push(() => cb(structuredClone(stored)));
              } else {
                cb(structuredClone(stored));
              }
            },
            set(data, cb) {
              const oldVal = stored.queryHistory;
              stored = { ...stored, ...structuredClone(data) };
              cb && cb();
              if (data.queryHistory !== undefined) {
                // Deliver onChanged asynchronously after set
                const snapshot = structuredClone(stored.queryHistory);
                setImmediate(() => {
                  for (const fn of changeListeners) {
                    fn({ queryHistory: { oldValue: oldVal, newValue: snapshot } }, 'local');
                  }
                });
              }
            }
          },
          onChanged: {
            addListener(fn) { changeListeners.push(fn); }
          }
        }
      },
      window: {}
    });
    loadScripts(context, ['src/utils/query-history.js']);
    return context.window.SMART_BOOKMARK_QUERY_HISTORY;
  }

  const tab1 = makeConcurrentTab();
  const tab2 = makeConcurrentTab();

  const p1 = tab1.recordClick('alpha', '1');
  const p2 = tab2.recordClick('beta', '2');

  // Wait for both reads to enqueue, then release both with identical empty snapshot simultaneously
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pendingGets.length, 2);
  pendingGets[0]();
  pendingGets[1]();

  await Promise.all([p1, p2]);
  // Allow async onChanged + conflict reconciliation microtasks to settle
  for (let i = 0; i < 6; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }

  assert.ok(stored.queryHistory.alpha && stored.queryHistory.alpha['1'], 'alpha should be preserved');
  assert.ok(stored.queryHistory.beta && stored.queryHistory.beta['2'], 'beta should be preserved');
});

test('SearchEngine keeps identical tie-breaking order before and after index build', () => {
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    performance,
    Map,
    document: {},
    setTimeout(fn) { fn(); },
    window: {}
  });

  loadScripts(context, [
    'src/utils/helpers.js',
    'src/utils/search-engine.js'
  ]);

  const engine = new context.window.SearchEngine();
  // Both bookmarks score identically for "alpha beta" (avg of 0.5 and 0.15 = 0.325),
  // while "beta" has B in titleMatches before A in urlMatches inside the index bucket.
  const bookmarks = [
    { id: 'A', title: 'notes alpha', url: 'https://example.com/beta', parentId: 'f1', tags: [] },
    { id: 'B', title: 'notes beta', url: 'https://example.com/alpha', parentId: 'f1', tags: [] }
  ];

  const before = engine.searchBookmarks('alpha beta', bookmarks);
  engine.buildIndexes([], bookmarks);
  const after = engine.searchBookmarks('alpha beta', bookmarks);

  assert.deepEqual(Array.from(before, x => x.id), ['A', 'B']);
  assert.deepEqual(Array.from(after, x => x.id), ['A', 'B']);
  assert.deepEqual(Array.from(after, x => x.score), Array.from(before, x => x.score));
});

test('background recordQueryClick serializes concurrent cross-tab writes without losing records', async () => {
  let messageListener = null;
  let stored = {};
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Map,
    Set,
    Date,
    Promise,
    URL,
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { messageListener = fn; } },
        getURL: p => 'chrome-extension://test/' + p
      },
      tabs: {
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} }
      },
      action: { onClicked: { addListener() {} } },
      storage: {
        local: {
          get(keys, cb) {
            setImmediate(() => cb(structuredClone(stored)));
          },
          set(data, cb) {
            setImmediate(() => {
              stored = { ...stored, ...structuredClone(data) };
              cb && cb();
            });
          },
          remove() {}
        }
      },
      bookmarks: {}
    }
  });

  loadScripts(context, ['src/background.js']);

  const send = (query, bookmarkId) => new Promise(resolve => {
    messageListener({ action: 'recordQueryClick', query, bookmarkId }, {}, resolve);
  });

  const [r1, r2] = await Promise.all([
    send('alpha', '1'),
    send('beta', '2')
  ]);

  assert.equal(r1.success, true);
  assert.equal(r2.success, true);
  assert.ok(stored.queryHistory.alpha && stored.queryHistory.alpha['1']);
  assert.ok(stored.queryHistory.beta && stored.queryHistory.beta['2']);
});

test('BookmarkAPI older out-of-order response does not pollute memory or persistent cache', async () => {
  let stored = {};
  const callbacks = [];

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Date,
    Promise,
    setTimeout(fn) { fn(); },
    chrome: {
      runtime: {
        id: 'test-ext',
        lastError: null,
        sendMessage(msg, cb) {
          callbacks.push(cb);
        }
      },
      storage: {
        local: {
          get(keys, cb) { cb(structuredClone(stored)); },
          set(data, cb) { stored = { ...stored, ...structuredClone(data) }; cb && cb(); },
          remove(keys) {
            for (const k of keys) delete stored[k];
          }
        }
      }
    },
    window: {}
  });

  loadScripts(context, ['src/utils/bookmark-api.js']);
  const api = context.window.SMART_BOOKMARK_API;

  // Trigger two overlapping bookmark fetches (e.g. second after clearCache / concurrent refresh)
  const p1 = api.getAllBookmarks();
  await new Promise(resolve => setImmediate(resolve));
  const p2 = api.getAllBookmarks();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(callbacks.length, 2);

  // Newer request resolves first
  callbacks[1]({ bookmarks: [{ id: 'new', title: 'New', url: 'https://new.example.com' }] });
  await p2;

  // Older request resolves last -> must NOT overwrite memory or persistent cache
  callbacks[0]({ bookmarks: [{ id: 'stale', title: 'Stale', url: 'https://stale.example.com' }] });
  await p1;

  const cached = await api.getAllBookmarks();
  assert.deepEqual(Array.from(cached, b => b.id), ['new']);
  assert.deepEqual(Array.from(stored.smart_bookmark_cache.bookmarks, b => b.id), ['new']);

  // In-flight request started before clearCache must also not repopulate cache after clearCache
  api.clearCache();
  const p3 = api.getAllBookmarks();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(callbacks.length, 3);
  api.clearCache();
  callbacks[2]({ bookmarks: [{ id: 'pre-clear', title: 'PreClear', url: 'https://old.example.com' }] });
  await p3;

  assert.equal(stored.smart_bookmark_cache, undefined);
  assert.equal(api.getCacheStatus().bookmarksMemoryCache.hasBookmarks, false);
});

test('importData shares background write queue with recordQueryClick so in-flight clicks cannot wipe imported history', async () => {
  let bgMessageListener = null;
  let stored = {
    queryHistory: {
      oldq: { '10': { count: 1, lastUsed: 100 } }
    }
  };
  let releaseBgClickRead = null;

  const bgContext = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Map,
    Set,
    Date,
    Promise,
    URL,
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { bgMessageListener = fn; } },
        getURL: p => 'chrome-extension://test/' + p
      },
      tabs: {
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} }
      },
      action: { onClicked: { addListener() {} } },
      storage: {
        local: {
          get(keys, cb) {
            if (!releaseBgClickRead) {
              // Hold background's first queryHistory read mid-flight
              const snap = structuredClone(stored);
              releaseBgClickRead = () => cb(snap);
            } else {
              cb(structuredClone(stored));
            }
          },
          set(data, cb) {
            stored = { ...stored, ...structuredClone(data) };
            cb && cb();
          },
          remove() {}
        }
      },
      bookmarks: {}
    }
  });
  loadScripts(bgContext, ['src/background.js']);

  const ioContext = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    URL,
    Blob,
    Map,
    Date,
    Promise,
    setTimeout() {},
    chrome: {
      runtime: {
        getManifest() { return { version: '1.0.2' }; },
        sendMessage(msg, cb) {
          bgMessageListener(msg, {}, cb);
        }
      },
      storage: {
        local: {
          get(keys, cb) { cb(structuredClone(stored)); },
          set(data, cb) { stored = { ...stored, ...structuredClone(data) }; cb && cb(); }
        }
      }
    },
    window: {
      SMART_BOOKMARK_API: {
        getAllFolders: async () => [{ id: '1', parentId: '0', title: 'Bookmarks Bar' }],
        getAllBookmarks: async () => [{ id: '10', parentId: '1', title: 'Site', url: 'https://example.com' }]
      }
    }
  });
  loadScripts(ioContext, ['src/utils/data-export-import.js']);

  // 1. Another tab records a click -> background reads old history and pauses mid-flight
  const clickPromise = new Promise(resolve => {
    bgMessageListener({ action: 'recordQueryClick', query: 'clickq', bookmarkId: '10' }, {}, resolve);
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof releaseBgClickRead, 'function');

  // 2. Current tab imports backup while background click write is still in flight
  const backupJson = JSON.stringify({
    version: 1,
    data: {
      tags: { bookmarks: {}, folders: {} },
      tagFilterStats: {},
      pins: { bookmarks: {}, folders: {} },
      queryHistory: {
        importedq: { '10': { count: 5, lastUsed: 500 } }
      }
    }
  });
  const importPromise = ioContext.window.SMART_BOOKMARK_DATA_IO.importData(backupJson, { allowLegacyV1: true });
  await new Promise(resolve => setImmediate(resolve));

  // 3. Release background's in-flight click read; import must execute AFTER it in the shared queue
  releaseBgClickRead();

  const [clickRes, importRes] = await Promise.all([clickPromise, importPromise]);
  assert.equal(clickRes.success, true);
  assert.equal(importRes.success, true, importRes.message);
  assert.deepEqual(stored.queryHistory, {
    importedq: { '10': { count: 5, lastUsed: 500 } }
  });
});

test('BookmarkAPI bypassCache skips memory and persistent caches to fetch fresh data', async () => {
  const freshFolders = [{ id: '1', parentId: '0', title: 'Fresh Bar' }];
  const freshBookmarks = [{ id: '200', parentId: '1', title: 'Fresh Site', url: 'https://fresh.example.com' }];
  let stored = {
    smart_bookmark_cache: {
      folders: [{ id: '1', parentId: '0', title: 'Stale Bar' }],
      bookmarks: [{ id: '100', parentId: '1', title: 'Stale Site', url: 'https://stale.example.com' }],
      timestamp: Date.now(),
      version: 1
    }
  };
  let bgCalls = [];

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    Date,
    Promise,
    setTimeout(fn) { fn(); },
    chrome: {
      runtime: {
        id: 'test-ext',
        lastError: null,
        sendMessage(msg, cb) {
          bgCalls.push(msg.action);
          if (msg.action === 'getBookmarks') cb({ folders: freshFolders });
          else if (msg.action === 'getAllBookmarks') cb({ bookmarks: freshBookmarks });
        }
      },
      storage: {
        local: {
          get(keys, cb) { cb(structuredClone(stored)); },
          set(data, cb) { stored = { ...stored, ...structuredClone(data) }; cb && cb(); },
          remove(keys) { for (const k of keys) delete stored[k]; }
        }
      }
    },
    window: {}
  });

  loadScripts(context, ['src/utils/bookmark-api.js']);
  const api = context.window.SMART_BOOKMARK_API;

  // Normal read hits persistent cache (populates memory cache too)
  const cachedBms = await api.getAllBookmarks();
  assert.equal(cachedBms[0].id, '100');
  assert.equal(bgCalls.length, 0);

  // bypassCache read skips both memory and persistent cache
  const liveFolders = await api.getAllFolders({ bypassCache: true });
  const liveBookmarks = await api.getAllBookmarks({ bypassCache: true });
  assert.equal(liveFolders[0].title, 'Fresh Bar');
  assert.equal(liveBookmarks[0].id, '200');
  assert.deepEqual(bgCalls, ['getBookmarks', 'getAllBookmarks']);

  // Subsequent normal read now reflects updated cache
  const afterBms = await api.getAllBookmarks();
  assert.equal(afterBms[0].id, '200');
});

test('syncTagsFromManager refreshes bookmark/folder tags across tabs, drops stale tag filter, and rebuilds search index', () => {
  const tagMap = {
    bookmarks: { b1: ['NewTag'] },
    folders: { f1: ['FolderTag'] }
  };
  let clearedIndexes = 0;
  let scheduledBuilds = 0;
  let searchedQueries = [];
  let updatedTabs = null;

  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    window: {
      SMART_BOOKMARK_CONSTANTS: {
        MODE_BOOKMARK_SEARCH: 'bookmark-search',
        SEARCH_INPUT_ID: 'search'
      },
      SMART_BOOKMARK_TAGS: {
        getTagsForItem: (type, id) => (tagMap[type] && tagMap[type][id] ? tagMap[type][id].slice() : []),
        getAllTags: () => ['NewTag', 'FolderTag']
      }
    }
  });

  loadScripts(context, ['src/modal/modal-manager-core.js']);

  const m = Object.create(context.ModalManager.prototype);
  Object.assign(m, {
    allBookmarks: [
      { id: 'b1', title: 'One', url: 'https://one.example.com', tags: ['OldTag'] },
      { id: 'b2', title: 'Two', url: 'https://two.example.com', tags: ['RemovedTag'] }
    ],
    allFolders: [
      { id: 'f1', title: 'Work', tags: [] }
    ],
    filteredBookmarks: [
      { id: 'b1', itemType: 'bookmark', tags: ['OldTag'] },
      { id: 'f1', itemType: 'folder', tags: [] }
    ],
    filteredFolders: [{ id: 'f1', tags: [] }],
    navigationStack: [{ type: 'search', results: [{ id: 'b1', itemType: 'bookmark', tags: ['OldTag'] }] }],
    currentTagFilter: 'RemovedTag',
    isInFolderView: false,
    isTagFilterPopoverOpen: false,
    uiManager: {
      isModalVisible: true,
      currentMode: 'bookmark-search',
      updateTagFilterTabs(tags, active) { updatedTabs = { tags, active }; }
    },
    searchEngine: { clearIndexes() { clearedIndexes++; } },
    scheduleBuildIndexes() { scheduledBuilds++; },
    refreshFilterBarState() {},
    getRoot: () => ({ getElementById: () => ({ value: 'NewTag' }) }),
    handleSearch(q) { searchedQueries.push(q); },
    updateBookmarkList() {}
  });

  m.syncTagsFromManager();

  assert.deepEqual(m.allBookmarks[0].tags, ['NewTag']);
  assert.deepEqual(m.allBookmarks[1].tags, []);
  assert.deepEqual(m.allFolders[0].tags, ['FolderTag']);
  assert.deepEqual(m.filteredBookmarks[0].tags, ['NewTag']);
  assert.deepEqual(m.filteredBookmarks[1].tags, ['FolderTag']);
  assert.deepEqual(m.navigationStack[0].results[0].tags, ['NewTag']);
  assert.equal(m.currentTagFilter, null);
  assert.equal(clearedIndexes, 1);
  assert.equal(scheduledBuilds, 1);
  assert.deepEqual(updatedTabs, { tags: ['NewTag', 'FolderTag'], active: null });
  assert.deepEqual(searchedQueries, ['NewTag']);
});
