export interface CustomMusicRecord {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  blob: Blob;
  addedAt: number;
}

const DB_NAME = 'pepelo_custom_music_db';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB tidak tersedia'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Gagal membuka IndexedDB'));
  });
}

function cleanTrackTitle(filename: string): string {
  const withoutExt = filename.replace(/\.[^/.]+$/, '').trim();
  return withoutExt || filename || 'Musik Kustom';
}

export async function listCustomTracks(): Promise<CustomMusicRecord[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as CustomMusicRecord[]) ?? [];
        items.sort((a, b) => a.addedAt - b.addedAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error ?? new Error('Gagal membaca daftar lagu'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function saveCustomTrack(file: File): Promise<CustomMusicRecord> {
  const db = await openDb();
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `trk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const mimeType =
    file.type ||
    (file.name.toLowerCase().endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg');

  const record: CustomMusicRecord = {
    id,
    name: cleanTrackTitle(file.name),
    sizeBytes: file.size,
    mimeType,
    blob: file,
    addedAt: Date.now(),
  };

  return await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve(record);
    req.onerror = () => reject(req.error ?? new Error('Gagal menyimpan file musik'));
    tx.oncomplete = () => db.close();
  });
}

export async function deleteCustomTrack(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('Gagal menghapus musik'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    // ignore storage errors
  }
}
