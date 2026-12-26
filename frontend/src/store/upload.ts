import { create } from 'zustand'
import { api } from '../lib/api'

export type UploadStatus = 'queued' | 'uploading' | 'done' | 'duplicate' | 'trashed' | 'unsupported' | 'too_large' | 'error'

export type UploadItem = {
  key: number
  file: File
  status: UploadStatus
  progress: number      // 0..1
  photoId?: number
  detail?: string       // server-side reason for a failure
}

/** Mirrors SUPPORTED_EXTENSIONS in backend/app/services/processing/scanner.py. */
export const UPLOAD_EXTENSIONS = [
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'tiff', 'tif', 'bmp',
  'raw', 'cr2', 'cr3', 'nef', 'arw', 'dng',
  'mp4', 'mov', 'avi', 'mkv', 'm4v', 'webm', 'mts', '3gp',
  'm2ts', 'm2t', 'ts', 'vob', 'mpg', 'mpeg', 'wmv', 'flv', 'ogv', 'mod',
]

// nginx rejects request bodies above 500 MB; leave room for the multipart envelope.
const MAX_BYTES = 499 * 1024 * 1024

type UploadStore = {
  items: UploadItem[]
  add: (files: File[]) => void
  retryFailed: () => void
  clear: () => void
}

let nextKey = 1
let running = false

function initialStatus(file: File): UploadStatus {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (!UPLOAD_EXTENSIONS.includes(ext)) return 'unsupported'
  if (file.size > MAX_BYTES) return 'too_large'
  return 'queued'
}

export const useUpload = create<UploadStore>()((set, get) => {
  const patch = (key: number, p: Partial<UploadItem>) =>
    set(s => ({ items: s.items.map(i => (i.key === key ? { ...i, ...p } : i)) }))

  // One file per request, one request at a time: a failure affects only that
  // file, and two identical files in one drop are recognised as duplicates.
  async function run() {
    if (running) return
    running = true
    try {
      for (;;) {
        const item = get().items.find(i => i.status === 'queued')
        if (!item) break
        patch(item.key, { status: 'uploading', progress: 0, detail: undefined })
        try {
          const form = new FormData()
          form.append('files', item.file)
          const { data } = await api.post('/v1/upload', form, {
            onUploadProgress: e => patch(item.key, { progress: e.total ? e.loaded / e.total : 0 }),
          })
          const r = data?.[0]
          if (r?.status === 'accepted') patch(item.key, { status: 'done', progress: 1, photoId: r.id })
          else if (r?.status === 'duplicate') patch(item.key, { status: r.trashed ? 'trashed' : 'duplicate', progress: 1, photoId: r.id })
          else if (r?.status === 'unsupported') patch(item.key, { status: 'unsupported' })
          else patch(item.key, { status: 'error', detail: r?.status?.replace(/^error:\s*/, '') })
        } catch (e: any) {
          const detail = e?.response?.data?.detail
          patch(item.key, {
            status: e?.response?.status === 413 ? 'too_large' : 'error',
            detail: typeof detail === 'string' ? detail : e?.message,
          })
        }
      }
    } finally {
      running = false
    }
  }

  return {
    items: [],
    add: files => {
      const added = files.map(file => ({ key: nextKey++, file, status: initialStatus(file), progress: 0 }))
      set(s => ({ items: [...s.items, ...added] }))
      void run()
    },
    retryFailed: () => {
      set(s => ({ items: s.items.map(i => (i.status === 'error' ? { ...i, status: 'queued' as const } : i)) }))
      void run()
    },
    clear: () => set({ items: [] }),
  }
})
