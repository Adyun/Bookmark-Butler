const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/utils/data-export-import.js'), 'utf8');
const bar = { id: '1', parentId: '0', title: 'Bookmarks bar' };
const bookmark = (id, title, parentId = '1') => ({ id, title, parentId, url: 'https://example.com' });

function fixture(folders, bookmarks, initial = {}) {
    let stored = structuredClone(initial);
    let blob;
    let writes = 0;
    const tree = { folders, bookmarks };
    class TestURL extends URL {
        static createObjectURL(value) { blob = value; return 'blob:test'; }
        static revokeObjectURL() {}
    }
    const context = vm.createContext({
        URL: TestURL, Blob, Map, Date, Promise, setTimeout() {},
        document: {
            createElement() { return { style: {}, click() {} }; },
            body: { appendChild() {}, removeChild() {} }
        },
        chrome: {
            runtime: { getManifest() { return { version: '1.0.2' }; } },
            storage: { local: {
                get(keys, callback) { callback(structuredClone(stored)); },
                set(data, callback) { stored = structuredClone(data); writes++; callback(); }
            } }
        },
        window: { SMART_BOOKMARK_API: {
            getAllFolders: async () => tree.folders,
            getAllBookmarks: async () => tree.bookmarks
        } }
    });
    vm.runInContext(source, context);
    const io = context.window.SMART_BOOKMARK_DATA_IO;
    return {
        tree,
        get stored() { return stored; },
        get writes() { return writes; },
        async exportBackup() {
            const result = await io.exportData();
            assert.equal(result.success, true, result.message);
            return blob.text();
        },
        importBackup: backup => io.importData(backup)
    };
}

function metadata(bookmarkIds = [], folderIds = []) {
    const tags = { bookmarks: {}, folders: {} };
    const pins = { bookmarks: {}, folders: {} };
    const history = {};
    bookmarkIds.forEach((id, i) => {
        tags.bookmarks[id] = ['tag-' + i];
        pins.bookmarks[id] = 100 + i;
        history[id] = { count: i + 1, lastUsed: 1000 + i };
    });
    folderIds.forEach((id, i) => {
        tags.folders[id] = ['folder-' + i];
        pins.folders[id] = 200 + i;
    });
    return {
        smart_bookmark_tags_v1: tags,
        smart_bookmark_pins_v1: pins,
        smart_bookmark_tag_filter_stats_v1: {},
        queryHistory: bookmarkIds.length ? { example: history } : {}
    };
}

test('same-folder duplicate URLs round-trip tags, pins and query history separately', async () => {
    const original = metadata(['10', '11']);
    const f = fixture([bar], [bookmark('10', 'Alpha'), bookmark('11', 'Beta')], original);
    const result = await f.importBackup(await f.exportBackup());
    assert.equal(result.success, true, result.message);
    assert.deepEqual(f.stored, original);
});

test('duplicate URLs map by title to changed IDs across devices', async () => {
    const f = fixture([bar], [bookmark('10', 'Alpha'), bookmark('11', 'Beta')], metadata(['10', '11']));
    const backup = await f.exportBackup();
    f.tree.folders = [{ id: '9', parentId: '0', title: '收藏夹栏' }];
    f.tree.bookmarks = [bookmark('21', 'Beta', '9'), bookmark('20', 'Alpha', '9')];
    assert.equal((await f.importBackup(backup)).success, true);
    const expected = metadata(['20', '21']);
    assert.deepEqual(f.stored, expected);
});

test('literal path separators remain distinct from actual folder nesting', async () => {
    const folders = [bar, { id: '2', parentId: '1', title: 'A / B' },
        { id: '3', parentId: '1', title: 'A' }, { id: '4', parentId: '3', title: 'B' }];
    const original = metadata(['10', '11'], ['2', '4']);
    const f = fixture(folders, [bookmark('10', 'Same', '2'), bookmark('11', 'Same', '4')], original);
    const result = await f.importBackup(await f.exportBackup());
    assert.equal(result.success, true, result.message);
    assert.deepEqual(f.stored, original);
});

test('ambiguous same-path same-title bookmarks do not get assigned arbitrarily', async () => {
    const original = metadata(['10', '11']);
    const f = fixture([bar], [bookmark('10', 'Same'), bookmark('11', 'Same')], original);
    const result = await f.importBackup(await f.exportBackup());
    assert.equal(result.success, false);
    assert.equal(f.writes, 0);
    assert.deepEqual(f.stored, original);
});

test('title disambiguation stays within path matches', async () => {
    const f = fixture([bar], [bookmark('10', 'Alpha')], metadata(['10']));
    const backup = await f.exportBackup();
    f.tree.folders.push({ id: '2', parentId: '1', title: 'Elsewhere' });
    f.tree.bookmarks = [bookmark('20', 'Beta'), bookmark('21', 'Gamma'), bookmark('22', 'Alpha', '2')];
    assert.equal((await f.importBackup(backup)).success, false);
    assert.equal(f.writes, 0);
});

test('duplicate folder paths are not overwritten in the path index', async () => {
    const original = metadata([], ['2', '3']);
    const f = fixture([bar, { id: '2', parentId: '1', title: 'Work' },
        { id: '3', parentId: '1', title: 'Work' }], [], original);
    assert.equal((await f.importBackup(await f.exportBackup())).success, false);
    assert.equal(f.writes, 0);
    assert.deepEqual(f.stored, original);
});

test('a uniquely titled bookmark can still match after moving folders', async () => {
    const f = fixture([bar], [bookmark('10', 'Alpha')], metadata(['10']));
    const backup = await f.exportBackup();
    f.tree.folders.push({ id: '2', parentId: '1', title: 'Moved' });
    f.tree.bookmarks = [bookmark('20', 'Alpha', '2'), bookmark('21', 'Beta', '2')];
    assert.equal((await f.importBackup(backup)).success, true);
    assert.deepEqual(f.stored, metadata(['20']));
});

test('v1 backup sanitizes non-string tags and malformed queryHistory/tagFilterStats', async () => {
    const f = fixture([bar], [bookmark('10', 'Alpha')]);
    const v1Backup = JSON.stringify({
        version: 1,
        data: {
            tags: {
                bookmarks: {
                    '10': [42, null, { bad: true }, '  Work  ', 'work', ''],
                    '11': [42]
                },
                folders: {
                    '1': [123, 'Dev']
                }
            },
            tagFilterStats: {
                Work: { label: 'Work', hitCount: 3, lastUsedAt: 1000 },
                broken: 'not-an-object'
            },
            pins: {
                bookmarks: { '10': 500, '11': 'bad' },
                folders: {}
            },
            queryHistory: {
                valid: {
                    '10': { count: 2, lastUsed: 1000 },
                    '11': { count: -1, lastUsed: 1000 },
                    '12': { count: 'bad', lastUsed: 1000 }
                },
                invalid: 'oops'
            }
        }
    });

    const result = await f.importBackup(v1Backup);
    assert.equal(result.success, true, result.message);
    assert.deepEqual(f.stored.smart_bookmark_tags_v1, {
        bookmarks: { '10': ['Work'] },
        folders: { '1': ['Dev'] }
    });
    assert.deepEqual(f.stored.smart_bookmark_tag_filter_stats_v1, {
        work: { label: 'Work', hitCount: 3, lastUsedAt: 1000 }
    });
    assert.deepEqual(f.stored.smart_bookmark_pins_v1, {
        bookmarks: { '10': 500 },
        folders: {}
    });
    assert.deepEqual(f.stored.queryHistory, {
        valid: { '10': { count: 2, lastUsed: 1000 } }
    });
});
