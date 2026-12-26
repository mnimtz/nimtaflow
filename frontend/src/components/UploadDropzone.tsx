import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Copy, Loader2, UploadCloud, X } from 'lucide-react'
import { useT } from '../i18n'
import { useAssistant } from '../store/assistant'
import { UPLOAD_EXTENSIONS, useUpload, type UploadItem } from '../store/upload'

const ACCEPT = UPLOAD_EXTENSIONS.map(e => `.${e}`).join(',')
const FAILED = new Set(['error', 'unsupported', 'too_large'])
const AUTO_CLOSE_MS = 30_000

/** Toolbar button that opens the file picker (also the way in on phones). */
export function UploadButton() {
  const { t } = useT()
  const input = useRef<HTMLInputElement>(null)
  const add = useUpload(s => s.add)
  return (
    <>
      <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" aria-label={t('upload.button')}
        onChange={e => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) add(f) }} />
      <button onClick={() => input.current?.click()} title={t('upload.buttonTitle')}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white transition-colors">
        <UploadCloud size={14} /> <span className="hidden sm:inline">{t('upload.button')}</span>
      </button>
    </>
  )
}

const isTextField = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))

/** Browsers name every copied picture "image.png"; give each one a name of its own. */
function namePasted(file: File, index: number): File {
  const generic = /^image\.(\w+)$/i.exec(file.name)
  if (!generic) return file
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
  return new File([file], `pasted-${stamp}${index ? `-${index + 1}` : ''}.${generic[1]}`, { type: file.type, lastModified: file.lastModified })
}

/** Accepts files dropped or pasted anywhere in the app and shows upload progress. */
export default function UploadDropzone({ enabled }: { enabled: boolean }) {
  const { t } = useT()
  const [dragging, setDragging] = useState(false)
  const [hovered, setHovered] = useState(false)
  const { items, add, clear, retryFailed } = useUpload()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const setResult = useAssistant(s => s.setResult)

  useEffect(() => {
    if (!enabled) return
    let depth = 0
    let internal = false   // dragging an <img> of the page itself also reports "Files"
    const hasFiles = (e: DragEvent) => !internal && !!e.dataTransfer?.types.includes('Files')
    const reset = () => { depth = 0; setDragging(false) }
    const onStart = () => { internal = true }
    const onEnd = () => { internal = false; reset() }
    const onEnter = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); depth++; setDragging(true) } }
    const onLeave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) reset() }
    const onOver = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy' } }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      reset()
      const files = [...(e.dataTransfer?.files ?? [])]
      if (files.length) add(files)
    }
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])]
      if (e.defaultPrevented || !files.length) return
      // Office apps copy text together with a picture of it: in a text field, the text wins.
      if (isTextField(e.target) && e.clipboardData!.types.includes('text/plain')) return
      e.preventDefault()
      add(files.map(namePasted))
    }
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragstart', onStart)
    window.addEventListener('dragend', onEnd)
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragstart', onStart)
      window.removeEventListener('dragend', onEnd)
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [enabled, add])

  const active = items.some(i => i.status === 'queued' || i.status === 'uploading')
  const uploaded = items.filter(i => i.status === 'done')

  // The gallery lists a photo only once its thumbnail exists, which a worker
  // creates shortly after the upload, so refresh a few times afterwards, even
  // if the panel has been closed by then.
  const refreshTimers = useRef<number[]>([])
  useEffect(() => {
    if (active || uploaded.length === 0) return
    refreshTimers.current.forEach(clearTimeout)
    refreshTimers.current = [1, 4, 10, 25, 60].map(s => window.setTimeout(() => {
      qc.invalidateQueries({ queryKey: ['photos', 'grid'] })
      qc.invalidateQueries({ queryKey: ['photo-buckets'] })
      qc.invalidateQueries({ queryKey: ['photo-stats'] })
    }, s * 1000))
  }, [active, uploaded.length, qc])
  useEffect(() => () => refreshTimers.current.forEach(clearTimeout), [])

  // Closing the tab would abort the running upload.
  useEffect(() => {
    if (!active) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active])

  const failed = items.filter(i => FAILED.has(i.status)).length

  // Close the finished panel by itself, but not under the mouse pointer, and
  // not while it shows a failure that has not been read or retried yet.
  useEffect(() => {
    if (items.length === 0) { setHovered(false); return }   // a removed panel gets no pointerleave
    if (active || failed > 0 || hovered) return
    const timer = setTimeout(clear, AUTO_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [items, active, failed, hovered, clear])

  const finished = items.filter(i => i.status !== 'queued' && i.status !== 'uploading').length
  const showable = items.flatMap(i => (i.photoId && i.status !== 'trashed' ? [i.photoId] : []))

  return (
    <>
      {dragging && (
        <div className="fixed inset-0 z-[110] bg-indigo-950/70 backdrop-blur-sm p-6 pointer-events-none">
          <div className="h-full rounded-3xl border-4 border-dashed border-indigo-300 flex flex-col items-center justify-center gap-3 text-white">
            <UploadCloud size={56} />
            <p className="text-xl font-semibold">{t('upload.dropTitle')}</p>
            <p className="text-sm text-indigo-200">{t('upload.dropHint')}</p>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <section aria-label={t('upload.panel')}
          onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(true) }}
          onPointerLeave={() => setHovered(false)}
          className="fixed z-50 bottom-20 md:bottom-6 left-4 md:left-[236px] w-[min(22rem,calc(100vw-2rem))] rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 shadow-2xl overflow-hidden">
          <header className="flex items-center gap-2 px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
            <p role="status" className="flex-1 text-sm font-medium text-zinc-900 dark:text-white">
              {active
                ? t('upload.progress', { done: finished, total: items.length })
                : t('upload.finished', { n: uploaded.length })}
              {!active && failed > 0 && <span className="text-red-500"> · {t('upload.failedCount', { n: failed })}</span>}
            </p>
            {!active && (
              <button onClick={clear} aria-label={t('upload.close')} title={t('upload.close')}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"><X size={16} /></button>
            )}
          </header>
          <ul className="max-h-56 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
            {items.map(i => <UploadRow key={i.key} item={i} />)}
          </ul>
          {!active && (showable.length > 0 || items.some(i => i.status === 'error')) && (
            <footer className="flex justify-end gap-2 px-4 py-2.5 border-t border-zinc-200 dark:border-zinc-800">
              {items.some(i => i.status === 'error') && (
                <button onClick={retryFailed} className="px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                  {t('upload.retry')}
                </button>
              )}
              {showable.length > 0 && (
                <button onClick={() => { setResult(showable, t('upload.resultLabel')); navigate('/gallery'); clear() }}
                  className="px-3 py-1.5 text-xs rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
                  {t('upload.show')}
                </button>
              )}
            </footer>
          )}
        </section>
      )}
    </>
  )
}

function UploadRow({ item }: { item: UploadItem }) {
  const { t } = useT()
  const { status } = item
  const failed = FAILED.has(status)
  // At 100 % the bytes are sent but the server is still hashing and saving.
  const label = status === 'uploading'
    ? (item.progress < 1 ? `${Math.round(item.progress * 100)}%` : t('upload.status.saving'))
    : t(`upload.status.${status}`)
  return (
    <li className="px-4 py-2 text-xs">
      <div className="flex items-center gap-2">
        {status === 'uploading' || status === 'queued'
          ? <Loader2 size={14} className={`shrink-0 text-indigo-500 ${status === 'uploading' ? 'animate-spin' : 'opacity-40'}`} />
          : failed ? <AlertTriangle size={14} className="shrink-0 text-red-500" />
            : status === 'done' ? <CheckCircle2 size={14} className="shrink-0 text-emerald-500" />
              : <Copy size={14} className="shrink-0 text-amber-500" />}
        <span className="flex-1 truncate text-zinc-800 dark:text-zinc-200" title={item.file.name}>{item.file.name}</span>
        <span className={`shrink-0 ${failed ? 'text-red-500' : 'text-zinc-500 dark:text-zinc-400'}`}>{label}</span>
      </div>
      {status === 'error' && item.detail && <p className="mt-1 pl-[22px] text-red-500 break-words">{item.detail}</p>}
    </li>
  )
}
