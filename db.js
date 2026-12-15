// 영수증을 휴대폰 브라우저 안(IndexedDB)에 저장하는 작은 도우미.
// 각 영수증: { id, date: 'YYYY-MM-DD', store, amount(숫자), image(Blob), createdAt }
// 사진은 Blob 그대로 넣지 않고 ArrayBuffer(imageData)로 바꿔 넣는다.
// 아이폰 사파리는 DB에서 꺼낸 Blob을 다시 저장하면(영수증 수정 등) 사진 파일이 깨지는 버그가 있다 (WebKit 235687).
// 꺼낼 때는 다시 Blob(image)으로 돌려주므로 앱의 다른 코드는 그대로 image를 쓴다.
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

  // 저장용으로 바꾸기: image(Blob) → imageData(ArrayBuffer). 이미 깨진 사진은 photoBroken 표시.
  async function pack(r) {
    const out = { ...r };
    delete out.image;
    if (r.image instanceof Blob) {
      try {
        out.imageData = await r.image.arrayBuffer();
        out.imageType = r.image.type || 'image/jpeg';
        delete out.photoBroken;
      } catch {
        delete out.imageData;
        out.photoBroken = true;
      }
    } else if (!r.image) {
      delete out.imageData; delete out.imageType;
    }
    return out;
  }
  // 꺼낼 때: imageData → 새 Blob
  function unpack(r) {
    if (r && r.imageData) {
      r.image = new Blob([r.imageData], { type: r.imageType || 'image/jpeg' });
      delete r.imageData;
    }
    return r;
  }

  // 예전 방식(Blob)으로 저장된 사진을 한 번 옮긴다. 이미 깨진 건 photoBroken 으로 표시해 둔다.
  let migrated;
  function migrate() {
    if (!migrated) {
      migrated = (async () => {
        const rows = await tx('readonly', (s) => s.getAll());
        const old = rows.filter((r) => r.image instanceof Blob);
        if (!old.length) return;
        const packed = [];
        for (const r of old) packed.push(await pack(r)); // 읽기는 트랜잭션 밖에서
        await tx('readwrite', (s) => packed.forEach((r) => s.put(r)));
      })().catch((e) => console.error('사진 옮기기 실패', e));
    }
    return migrated;
  }
  async function getAllUnpacked(fn) {
    await migrate();
    return (await tx('readonly', fn)).map(unpack);
  }

  return {
    migrate,
    async put(r) { await migrate(); const p = await pack(r); return tx('readwrite', (s) => s.put(p)); },
    async get(id) { await migrate(); return unpack(await tx('readonly', (s) => s.get(id))); },
    remove: (id) => tx('readwrite', (s) => s.delete(id)),
    // month: 'YYYY-MM'
    async listMonth(month) {
      const range = IDBKeyRange.bound(month + '-01', month + '-31￿');
      const rows = await getAllUnpacked((s) => s.index('date').getAll(range));
      return rows.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
    },
    // thisMonth('YYYY-MM') 이전 날짜의 영수증 중 사진이 있는 것
    async listOldWithPhoto(thisMonth) {
      const rows = await getAllUnpacked((s) => s.index('date').getAll(IDBKeyRange.upperBound(thisMonth + '-01', true)));
      return rows.filter((r) => r.image || r.photoBroken);
    },
    async countOldPhotos(thisMonth) {
      return (await this.listOldWithPhoto(thisMonth)).length;
    },
    async deleteOldPhotos(thisMonth) {
      const rows = await this.listOldWithPhoto(thisMonth);
      await tx('readwrite', (s) => rows.forEach((r) => { delete r.image; delete r.imageData; delete r.imageType; delete r.photoBroken; r.photoDeleted = true; s.put(r); }));
      return rows.length;
    },
    async deleteMonth(month) {
      const rows = await this.listMonth(month);
      await tx('readwrite', (s) => rows.forEach((r) => s.delete(r.id)));
      return rows.length;
    },
  };
})();
