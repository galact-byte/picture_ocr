const HISTORY = 'evidence-library-history-v1';
export function hasLibraryHistory(): boolean {
  const value = localStorage.getItem(HISTORY);
  if (value !== null && value !== 'present' && value !== 'empty') throw new Error('数据库历史标记损坏。');
  return value === 'present';
}
export function markLibraryHistory(present = true): void { localStorage.setItem(HISTORY, present ? 'present' : 'empty'); }

/** 只读探测，首次创建事件立即中止；这发生在浏览器恢复之后，不是物理清库前保护。 */
export function inspectStorageHistory(afterCommittedWrite = false): Promise<string | null> {
  return new Promise(resolve => {
    let request: IDBOpenDBRequest;
    let database: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      try { transaction?.abort(); } catch { /* 事务已经结束。 */ }
      database?.close(); resolve(value);
    };
    const timer = setTimeout(() => finish('数据库状态检查超时，请保留原数据并重试或选择备份。'), 60000);
    try { request = indexedDB.open('evidence-collector-db'); }
    catch (error) { finish(`无法检查数据库：${String(error)}`); return; }
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) request.transaction?.abort();
    };
    request.onerror = () => {
      try { finish(hasLibraryHistory() ? '检测到历史使用记录，但数据库已不存在或被浏览器重建。已暂停自动写入与备份轮换。' : request.error?.name === 'AbortError' ? null : '数据库无法打开，请选择备份恢复或重试。'); }
      catch { finish('无法读取独立历史标记，已暂停自动写入。'); }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; }
      database = db;
      const stores = ['projects', 'project', 'projectGroups', 'settings'].filter(name => db.objectStoreNames.contains(name));
      if (!stores.length) { db.close(); finish('数据库缺少项目结构，请保留原数据并选择备份。'); return; }
      const tx = db.transaction(stores, 'readonly');
      transaction = tx;
      const reads = stores.map(name => tx.objectStore(name).count());
      tx.oncomplete = () => {
        db.close();
        try {
          if (reads.some(r => r.result > 0)) { markLibraryHistory(); finish(null); }
          else if (afterCommittedWrite) { markLibraryHistory(false); finish(null); }
          else finish(hasLibraryHistory() ? '检测到历史使用记录，但数据库为空。已暂停自动写入与备份轮换，请核对数据位置或从独立副本恢复。' : null);
        } catch { finish('无法保存独立历史标记，请检查浏览器存储权限。'); }
      };
      tx.onabort = () => { db.close(); finish('数据库检查事务失败，请保留原数据并选择备份。'); };
    };
  });
}
