/** A few named values kept on this device. Uses IndexedDB, which can hold more than localStorage and survives restarts. */
let opening: Promise<IDBDatabase> | undefined
function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('family-dash', 1)
    req.onupgradeneeded = () => { req.result.createObjectStore('saved'); req.result.createObjectStore('changes') }
    req.onsuccess = () => {
      // iPhones can close the database while the app is in the background, so the next use opens it again.
      req.result.onclose = () => { opening = undefined }
      resolve(req.result)
    }
    req.onerror = () => reject(req.error)
  }).catch((error) => { opening = undefined; throw error })
  return opening
}

type Name = 'saved' | 'changes'
/** Resolves once the change is safely written, not just accepted. */
async function run<T>(name: Name, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void, again = true): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode)
      const req = work(tx.objectStore(name))
      tx.oncomplete = () => resolve(req ? req.result : (undefined as T))
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  } catch (error) {
    if (!again || (error as Error)?.name !== 'InvalidStateError') throw error
    opening = undefined
    return run(name, mode, work, false)
  }
}
export const read = <T>(name: Name, key: string) => run<T | undefined>(name, 'readonly', (s) => s.get(key))
export const readAll = <T>(name: Name) => run<T[]>(name, 'readonly', (s) => s.getAll())
export const write = (name: Name, key: string, value: unknown) => run(name, 'readwrite', (s) => { s.put(value, key) })
export const remove = (name: Name, key: string) => run(name, 'readwrite', (s) => { s.delete(key) })

/** Browsers only offer randomUUID on secure pages, and the hub can be opened over plain http on its own network. */
export function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 15) | 64
  b[8] = (b[8]! & 63) | 128
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('')
}
