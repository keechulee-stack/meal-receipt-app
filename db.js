// 영수증을 휴대폰 브라우저 안(IndexedDB)에 저장하는 작은 도우미.
// 각 영수증: { id, date: 'YYYY-MM-DD', store, amount(숫자), image(Blob), createdAt }
const DB = (() => {
  const NAME = 'meal-receipts';
  const STORE = 'receipts';
  let dbPromise;

  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(NAME, 1);
        req.onupgradeneeded = () => {
          const os = req.result.createObjectStore(STORE, { keyPath: 'id' });
          os.createIndex('date', 'date');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const result = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
      t.onerror = () => reject(t.error);
    });
  }

  return {
    put: (r) => tx('readwrite', (s) => s.put(r)),
    get: (id) => tx('readonly', (s) => s.get(id)),
    remove: (id) => tx('readwrite', (s) => s.delete(id)),
    // month: 'YYYY-MM'
    async listMonth(month) {
      const range = IDBKeyRange.bound(month + '-01', month + '-31￿');
      const rows = await tx('readonly', (s) => s.index('date').getAll(range));
      return rows.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
    },
    // thisMonth('YYYY-MM') 이전 날짜의 영수증 중 사진이 있는 것
    async listOldWithPhoto(thisMonth) {
      const rows = await tx('readonly', (s) => s.index('date').getAll(IDBKeyRange.upperBound(thisMonth + '-01', true)));
      return rows.filter((r) => r.image);
    },
    async countOldPhotos(thisMonth) {
      return (await this.listOldWithPhoto(thisMonth)).length;
    },
    async deleteOldPhotos(thisMonth) {
      const rows = await this.listOldWithPhoto(thisMonth);
      await tx('readwrite', (s) => rows.forEach((r) => { r.image = null; r.photoDeleted = true; s.put(r); }));
      return rows.length;
    },
    async deleteMonth(month) {
      const rows = await this.listMonth(month);
      await tx('readwrite', (s) => rows.forEach((r) => s.delete(r.id)));
      return rows.length;
    },
  };
})();
