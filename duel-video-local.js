/**
 * Vidéos de duel en local (IndexedDB) — même origine / même PC que le projecteur.
 * Référence stockée dans Firestore : "localvideo:{id}"
 */

const DB_NAME = 'concours-duel-videos';
const DB_VERSION = 1;
const STORE = 'videos';

export function isLocalDuelVideoRef(ref) {
    return typeof ref === 'string' && ref.startsWith('localvideo:');
}

export function localDuelVideoIdFromRef(ref) {
    if (!isLocalDuelVideoRef(ref)) return '';
    return String(ref).slice('localvideo:'.length);
}

export function makeLocalDuelVideoRef(id) {
    return 'localvideo:' + id;
}

function openDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE, { keyPath: 'id' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
}

/** Enregistre un fichier/Blob localement. */
export async function saveLocalDuelVideo(id, file) {
    if (!id || !file) throw new Error('id/file manquant');
    const db = await openDb();
    const record = {
        id: String(id),
        blob: file,
        name: file.name || '',
        type: file.type || 'video/mp4',
        size: file.size || 0,
        updatedAt: Date.now()
    };
    await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
        tx.objectStore(STORE).put(record);
    });
    db.close();
    return makeLocalDuelVideoRef(id);
}

/** Retourne une object URL blob: jouable, ou '' si absent. */
export async function getLocalDuelVideoObjectUrl(idOrRef) {
    const id = isLocalDuelVideoRef(idOrRef) ? localDuelVideoIdFromRef(idOrRef) : String(idOrRef || '');
    if (!id) return '';
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
    });
    db.close();
    if (!record || !record.blob) return '';
    return URL.createObjectURL(record.blob);
}

export async function deleteLocalDuelVideo(idOrRef) {
    const id = isLocalDuelVideoRef(idOrRef) ? localDuelVideoIdFromRef(idOrRef) : String(idOrRef || '');
    if (!id) return;
    const db = await openDb();
    await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
        tx.objectStore(STORE).delete(id);
    });
    db.close();
}

export async function hasLocalDuelVideo(idOrRef) {
    const id = isLocalDuelVideoRef(idOrRef) ? localDuelVideoIdFromRef(idOrRef) : String(idOrRef || '');
    if (!id) return false;
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
    });
    db.close();
    return !!(record && record.blob);
}
