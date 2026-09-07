const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const root = process.env.BOOKMARK_REVIEW_ROOT || path.join(__dirname, '..');
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject}; }
function fixture() {
  const input = {value:''};
  const api = {
    getAllFolders: async () => [{id:'f1',title:'Folder'},{id:'f2',parentId:'f1',title:'New child'}],
    getAllBookmarks: async () => [{id:'b2',parentId:'f1',title:'New bookmark',url:'https://example.com/new'}]
  };
  const context = vm.createContext({console:{log(){},warn(){},error(){}},performance,Promise,Map,URL,
    setTimeout(){},requestAnimationFrame(){},window:{
      SMART_BOOKMARK_API:api,
      SMART_BOOKMARK_CONSTANTS:{MODE_BOOKMARK_SEARCH:'bookmark-search',MODE_FOLDER_SELECT:'folder-select',SEARCH_INPUT_ID:'search'},
      SMART_BOOKMARK_SORTING:{updateFolderActivity:async x=>x,sortByActivity:x=>x}
    }});
  for(const file of ['core','data','navigation','search']) {
    vm.runInContext(fs.readFileSync(path.join(root,`src/modal/modal-manager-${file}.js`),'utf8'),context);
  }
  const m=Object.create(context.ModalManager.prototype);
  Object.assign(m,{
    dataLoadGeneration:0,folderNavGeneration:0,searchGeneration:0,
    foldersPrefetched:true,allFolders:[{id:'f1',title:'Folder'}],allBookmarks:[],
    filteredBookmarks:[{id:'__back__',itemType:'back'},{id:'old',itemType:'bookmark'}],
    isInFolderView:true,currentFolderId:'f1',currentFolderTitle:'Folder',lastSearchQuery:'',
    navigationStack:[{type:'search',query:'',results:[{id:'search-result',itemType:'bookmark'}]}],
    currentFilter:'all',currentTagFilter:null,breadcrumbCache:new Map(),
    getRoot(){return {getElementById(){return input;}};},
    closeTagFilterPopover(){},scheduleBuildIndexes(){},clearBreadcrumbCache(){},refreshFilterBarState(){},applyFilterBarModeState(){},
    uiManager:{isModalVisible:true,currentMode:'bookmark-search',
      showLoadingState(){m.screen='loading';},showEmptyState(){m.screen='empty';},
      setMode(mode){this.currentMode=mode;input.value='';},
      toggleMode(){this.setMode(this.currentMode==='bookmark-search'?'folder-select':'bookmark-search');}},
    keyboardManager:{currentItems:[],setCurrentItems(x){this.currentItems=x;},setSelectedIndex(){},navigateToFirst(){},setMode(){}},
    searchEngine:{searchAll(q,bms){return bms.map(b=>({...b,itemType:'bookmark'}));}},
    languageManager:{t:x=>x,updateUI(){}},
    updateBookmarkList(){m.screen='results';m.renderedIds=Array.from(m.filteredBookmarks,x=>x.id);},
    handleLoadError(type,error){m.screen='error';m.error=error;},
    loadFolders(){m.screen='folders';},screen:'old folder'
  });
  return {m,api,input};
}
test('folder refresh preserves visible results until both indexes are ready, then updates in place',async()=>{
  const {m,api}=fixture();const folders=deferred();api.getAllFolders=()=>folders.promise;
  m.currentFilter='bookmark';m.currentTagFilter='work';
  const pending=m.loadBookmarks({refreshFolders:true});
  assert.equal(m.screen,'old folder');
  folders.resolve([{id:'f1',title:'Folder'},{id:'f2',parentId:'f1',title:'New child'}]);
  await pending;await flush();
  assert.equal(m.screen,'results');assert.deepEqual(m.renderedIds,['__back__','f2','b2']);
  assert.equal(m.currentFolderId,'f1');assert.equal(m.navigationStack.length,1);
  assert.equal(m.currentFilter,'bookmark');assert.equal(m.currentTagFilter,'work');
  assert.deepEqual(Array.from(m.keyboardManager.currentItems,x=>x.id),m.renderedIds);
});
test('deleting the last bookmark still renders the back row',async()=>{
  const {m,api}=fixture();api.getAllBookmarks=async()=>[];api.getAllFolders=async()=>[{id:'f1'}];
  await m.loadBookmarks();await flush();assert.equal(m.screen,'results');assert.deepEqual(m.renderedIds,['__back__']);
});
test('returning to search while refresh is pending prevents stale result replacement',async()=>{
  const {m,api}=fixture();const bookmarks=deferred();api.getAllBookmarks=()=>bookmarks.promise;
  const pending=m.loadBookmarks();await flush();m.goBack();
  bookmarks.resolve([{id:'b2',parentId:'f1',url:'https://example.com'}]);await pending;await flush();
  assert.deepEqual(m.renderedIds,['search-result']);assert.equal(m.filteredBookmarks[0].id,'search-result');
});
test('switching modes clears folder state and allows bookmark results to render again',async()=>{
  const {m}=fixture();m.toggleMode();assert.equal(m.isInFolderView,false);assert.equal(m.currentFolderId,null);
  assert.equal(m.navigationStack.length,0);m.toggleMode();await flush();
  assert.equal(m.screen,'results');assert.deepEqual(m.renderedIds,['b2']);
});
test('setMode invalidates an unfinished folder navigation',async()=>{
  const {m}=fixture();const bookmarks=deferred();m.getLocalSubFolders=()=>[];m.getLocalBookmarksByFolder=()=>bookmarks.promise;
  const pending=m.enterFolder('f1','Folder');m.setMode('folder-select');
  bookmarks.resolve([{id:'late',url:'https://example.com'}]);await pending;
  assert.equal(m.screen,'folders');assert.equal(m.isInFolderView,false);
});
test('hiding during refresh prevents list updates',async()=>{
  const {m,api}=fixture();const bookmarks=deferred();api.getAllBookmarks=()=>bookmarks.promise;
  const pending=m.loadBookmarks();await flush();m.uiManager.isModalVisible=false;m.dataLoadGeneration++;m.folderNavGeneration++;
  bookmarks.resolve([{id:'late',url:'https://example.com'}]);await pending;await flush();assert.equal(m.screen,'old folder');
});
test('refresh failure reaches error handling rather than leaving a loading state',async()=>{
  const {m,api}=fixture();api.getAllBookmarks=async()=>{throw new Error('unavailable');};
  await m.loadBookmarks();await flush();assert.equal(m.screen,'error');assert.equal(m.error.message,'unavailable');
});
test('ordinary bookmark load still renders results',async()=>{
  const {m}=fixture();m.isInFolderView=false;await m.loadBookmarks();await flush();
  assert.equal(m.screen,'results');assert.deepEqual(m.renderedIds,['b2']);
});
