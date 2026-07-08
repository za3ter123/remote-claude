/**
 * Persists the client's X25519 keypair in IndexedDB — NEVER in localStorage
 * (see PROTOCOL.md M2 "Key storage"). IndexedDB isn't readable by a simple
 * XSS payload that greps localStorage, and keeps the raw key material out of
 * the synchronous storage API entirely.
 */
const DB_NAME = 'remote-claude-e2e'
const STORE = 'keys'
const KEY_ID = 'client-keypair'

export interface StoredKeyPair {
  publicKey: string // base64
  privateKey: string // base64
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function loadStoredKeypair(): Promise<StoredKeyPair | null> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const req = tx.objectStore(STORE).get(KEY_ID)
    req.onsuccess = () => resolve((req.result as StoredKeyPair | undefined) ?? null)
    req.onerror = () => reject(req.error)
  })
}

export async function saveKeypair(stored: StoredKeyPair): Promise<void> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(stored, KEY_ID)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}
