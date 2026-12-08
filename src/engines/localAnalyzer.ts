import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Output, WavOutputFormat } from 'mediabunny'
import type { SuggestedClip } from './types'

type TranscriptChunk = { start: number; end: number; text: string }
type WorkerReply = { id: number; type: string; message?: string; progress?: any; transcript?: TranscriptChunk[]; clips?: SuggestedClip[]; answer?: string; device?: string }

function waitForReply(worker: Worker, id: number, onProgress?: (message: string) => void): Promise<WorkerReply> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', handle)
      worker.removeEventListener('error', handleError)
      worker.removeEventListener('messageerror', handleMessageError)
    }
    const handleError = (event: ErrorEvent) => {
      cleanup()
      reject(new Error(event.message || 'Worker AI lokal berhenti secara tidak terduga.'))
    }
    const handleMessageError = () => {
      cleanup()
      reject(new Error('Respons Worker AI lokal tidak dapat dibaca.'))
    }
    const handle = (event: MessageEvent<WorkerReply>) => {
      const data = event.data
      if (data.id !== id) return
      if (data.type === 'progress') {
        const p = data.progress
        const label = typeof p?.progress === 'number' ? Math.round(p.progress) + '%' : typeof p?.file === 'string' ? p.file : ''
        if (label) onProgress?.(label)
        return
      }
      if (data.type === 'status') {
        onProgress?.(data.message || 'Memproses model lokal…')
        return
      }
      cleanup()
      if (data.type === 'error') reject(new Error(data.message || 'Local AI gagal.'))
      else resolve(data)
    }
    worker.addEventListener('message', handle)
    worker.addEventListener('error', handleError)
    worker.addEventListener('messageerror', handleMessageError)
  })
}

let requestId = 0

async function extractWav(file: File, start: number, end: number): Promise<ArrayBuffer> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const target = new BufferTarget()
  const output = new Output({ format: new WavOutputFormat(), target })
  const conversion = await Conversion.init({
    input, output, tracks: 'primary', trim: { start, end },
    video: { discard: true }, audio: { sampleRate: 16000 },
  })
  if (!conversion.isValid) throw new Error('Audio video tidak dapat diekstrak untuk transkripsi lokal.')
  await conversion.execute()
  if (!target.buffer || target.buffer.byteLength < 1000) throw new Error('Audio kosong atau tidak tersedia.')
  return target.buffer
}

export async function analyzeVideoLocally(
  file: File,
  duration: number,
  onProgress: (message: string) => void,
): Promise<SuggestedClip[]> {
  const worker = new Worker(new URL('./localModel.worker.ts', import.meta.url), { type: 'module' })
  const transcript: TranscriptChunk[] = []
  const llmVariant = localStorage.getItem('clipforge-local-llm-variant') === 'full' ? 'full' : 'lite'
  try {
    const segmentSeconds = 90
    const count = Math.ceil(duration / segmentSeconds)
    for (let index = 0; index < count; index++) {
      const start = index * segmentSeconds
      const end = Math.min(duration, start + segmentSeconds)
      onProgress('Menyiapkan audio lokal ' + (index + 1) + '/' + count + '…')
      const audio = await extractWav(file, start, end)
      const id = ++requestId
      const replyPromise = waitForReply(worker, id, onProgress)
      worker.postMessage({ id, type: 'transcribe', audio, offset: start, duration: end - start }, [audio])
      const reply = await replyPromise
      if (reply.transcript) transcript.push(...reply.transcript)
      onProgress('Transkrip lokal ' + (index + 1) + '/' + count + ' selesai.')
    }
    if (!transcript.some(item => item.text.trim())) throw new Error('Whisper tidak menemukan percakapan yang bisa ditranskripsi.')
    const id = ++requestId
    onProgress((llmVariant === 'lite' ? 'Qwen Lite Q4F16' : 'Qwen Original Q4') + ' sedang memilih momen terbaik dari transkrip…')
    const replyPromise = waitForReply(worker, id, onProgress)
    worker.postMessage({ id, type: 'recommend', duration, transcript, variant: llmVariant })
    const result = await replyPromise
    if (!Array.isArray(result.clips) || !result.clips.length) throw new Error('Qwen belum menghasilkan rekomendasi klip.')
    return result.clips
  } finally {
    worker.terminate()
  }
}
