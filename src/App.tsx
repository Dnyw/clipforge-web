import { useEffect, useRef, useState } from 'react'
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  WavOutputFormat,
  Output,
} from 'mediabunny'
import { Clapperboard, Upload, Scissors, Download, Sparkles, Smartphone, Film, Clock3, AlertCircle, Settings2, MessageCircle } from 'lucide-react'
import EngineManager from './components/EngineManager'
import ChatAssistant from './components/ChatAssistant'
import { analyzeVideoLocally } from './engines/localAnalyzer'

type SuggestedClip = { start: number; end: number; title: string; reason: string; hook: string; score?: number; category?: string }
type ProcessLog = { id: number; time: string; text: string; level: 'info' | 'success' | 'error' }
type SpeakerPoint = { time: number; centerX: number; confidence: number }

async function extractClipAudio(file: File, start: number, end: number): Promise<ArrayBuffer> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const target = new BufferTarget()
  const output = new Output({ format: new WavOutputFormat(), target })
  const conversion = await Conversion.init({
    input, output, tracks: 'primary',
    trim: { start, end },
    video: { discard: true },
    audio: { sampleRate: 16000 },
  })
  if (!conversion.isValid) throw new Error('Audio video tidak dapat dibaca untuk analisis pembicara.')
  await conversion.execute()
  if (!target.buffer || target.buffer.byteLength < 1000) throw new Error('Track audio kosong atau tidak tersedia.')
  return target.buffer
}

async function captureSpeakerFrames(file: File, start: number, duration: number): Promise<{ offsetSeconds: number; data: string }[]> {
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  video.src = url
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('Gagal membaca frame untuk speaker tracking.'))
      video.load()
    })
    const count = Math.min(45, Math.max(12, Math.ceil(duration / 2)))
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas tidak tersedia untuk speaker tracking.')
    const frames: { offsetSeconds: number; data: string }[] = []
    for (let i = 0; i < count; i++) {
      const offsetSeconds = Math.min(duration - 0.04, (i + 0.5) * duration / count)
      const seek = Math.min(video.duration - 0.04, start + offsetSeconds)
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('Timeout saat mengambil frame speaker tracking.')), 12000)
        video.onseeked = () => { window.clearTimeout(timeout); resolve() }
        video.currentTime = Math.max(0, seek)
      })
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', 0.48).split(',')[1]
      if (data) frames.push({ offsetSeconds, data })
    }
    return frames
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

async function analyzeSpeakerTrack(file: File, start: number, end: number): Promise<SpeakerPoint[]> {
  const duration = end - start
  const [audio, frames] = await Promise.all([
    extractClipAudio(file, start, end),
    captureSpeakerFrames(file, start, duration),
  ])
  const response = await fetch(AI_WORKER_URL + 'speaker-track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ duration, audio: bufferToBase64(audio), frames }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Analisis pembicara gagal (' + response.status + ').')
  const points = Array.isArray(result.points) ? result.points as SpeakerPoint[] : []
  if (!points.length) throw new Error('AI belum dapat menentukan posisi pembicara dari klip ini.')
  return points
}


const AI_WORKER_URL = 'https://clipforge-ai.deniiw78.workers.dev/'

function bufferToBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)))
  }
  return btoa(binary)
}

async function captureAudioAsWav(file: File, startSeconds: number, durationSeconds: number): Promise<ArrayBuffer> {
  const video = document.createElement('video') as HTMLVideoElement & {
    captureStream?: () => MediaStream
    mozCaptureStream?: () => MediaStream
  }
  const url = URL.createObjectURL(file)
  video.preload = 'auto'
  video.playsInline = true
  video.muted = true
  video.src = url
  let context: AudioContext | undefined
  let stream: MediaStream | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('Browser tidak dapat membaca audio video.'))
      video.load()
    })
    const capture = video.captureStream || video.mozCaptureStream
    if (!capture) throw new Error('Browser belum mendukung audio capture. Gunakan Firefox terbaru.')
    stream = capture.call(video)
    const audioTracks = stream.getAudioTracks()
    if (!audioTracks.length) throw new Error('Track audio tidak ditemukan pada video.')
    const seekTo = Math.min(startSeconds, Math.max(0, video.duration - 0.1))
    if (Math.abs(video.currentTime - seekTo) > 0.05) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('Gagal berpindah ke sampel audio.')), 15000)
        video.onseeked = () => { window.clearTimeout(timeout); resolve() }
        video.currentTime = seekTo
      })
    }
    const recorderStream = new MediaStream(audioTracks)
    const mimeType = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/ogg', 'audio/webm']
      .find(type => MediaRecorder.isTypeSupported(type))
    const recorder = new MediaRecorder(recorderStream, mimeType ? { mimeType } : undefined)
    const chunks: BlobPart[] = []
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve() })
    recorder.start(250)
    await video.play()
    const endAt = Math.min(video.duration, seekTo + durationSeconds)
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Pengambilan sampel audio melewati batas waktu.')), (durationSeconds + 20) * 1000)
      const check = () => {
        if (video.currentTime >= endAt - 0.08 || video.ended) {
          window.clearTimeout(timeout)
          resolve()
        } else {
          window.requestAnimationFrame(check)
        }
      }
      check()
    })
    video.pause()
    if (recorder.state !== 'inactive') recorder.stop()
    await stopped
    const recorded = new Blob(chunks, { type: recorder.mimeType || 'audio/ogg' })
    if (recorded.size < 500) throw new Error('Sampel audio hasil rekaman kosong.')
    context = new AudioContext()
    const decoded = await context.decodeAudioData(await recorded.arrayBuffer())
    const outputRate = 16000
    const frameCount = Math.floor(decoded.duration * outputRate)
    const wav = new ArrayBuffer(44 + frameCount * 2)
    const view = new DataView(wav)
    const write = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
    }
    write(0, 'RIFF')
    view.setUint32(4, 36 + frameCount * 2, true)
    write(8, 'WAVE')
    write(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, outputRate, true)
    view.setUint32(28, outputRate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    write(36, 'data')
    view.setUint32(40, frameCount * 2, true)
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
    for (let i = 0; i < frameCount; i++) {
      const position = i * decoded.sampleRate / outputRate
      const left = Math.floor(position)
      const fraction = position - left
      let sample = 0
      for (const channel of channels) {
        const a = channel[Math.min(left, channel.length - 1)] || 0
        const b = channel[Math.min(left + 1, channel.length - 1)] || 0
        sample += a + (b - a) * fraction
      }
      sample /= channels.length
      const clamped = Math.max(-1, Math.min(1, sample))
      view.setInt16(44 + i * 2, clamped < 0 ? clamped * 32768 : clamped * 32767, true)
    }
    return wav
  } finally {
    video.pause()
    stream?.getTracks().forEach(track => track.stop())
    await context?.close()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}


async function captureVideoFrames(file: File, startSeconds: number, durationSeconds: number): Promise<{ offsetSeconds: number; data: string }[]> {
  const video = document.createElement('video')
  const url = URL.createObjectURL(file)
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  video.src = url
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error('Browser tidak dapat membaca frame video.'))
      video.load()
    })
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas tidak tersedia untuk analisis visual.')
    const offsets = [...new Set([durationSeconds * 0.25, durationSeconds * 0.75])]
    const frames: { offsetSeconds: number; data: string }[] = []
    for (const offset of offsets) {
      const absoluteTime = Math.min(Math.max(0, video.duration - 0.08), startSeconds + offset)
      if (Math.abs(video.currentTime - absoluteTime) > 0.05) {
        await new Promise<void>((resolve, reject) => {
          const timeout = window.setTimeout(() => reject(new Error('Gagal mengambil frame video.')), 12000)
          video.onseeked = () => { window.clearTimeout(timeout); resolve() }
          video.currentTime = absoluteTime
        })
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const encoded = canvas.toDataURL('image/jpeg', 0.55).split(',')[1]
      if (encoded) frames.push({ offsetSeconds: offset, data: encoded })
    }
    return frames
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

function timeLabel(value: number) {
  if (!Number.isFinite(value)) return '00:00'
  const s = Math.max(0, Math.floor(value))
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
    .filter((v, i) => i === 0 || v > 0 || (i === 2 && s >= 3600))
    .map(v => String(v).padStart(2, '0')).join(':')
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [videoUrl, setVideoUrl] = useState('')
  const [duration, setDuration] = useState(0)
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(30)
  const [loading, setLoading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState('')
  const [exportUrl, setExportUrl] = useState('')
  const [exportName, setExportName] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [aiMessage, setAiMessage] = useState('')
  const [aiClips, setAiClips] = useState<SuggestedClip[]>([])
  const [processLogs, setProcessLogs] = useState<ProcessLog[]>([])
  const [logPanelOpen, setLogPanelOpen] = useState(false)
  const [logPanelMinimized, setLogPanelMinimized] = useState(false)
  const [activeEngine, setActiveEngine] = useState<'gemini' | 'local'>(() => localStorage.getItem('clipforge-active-engine') === 'local' ? 'local' : 'gemini')
  const [engineManagerOpen, setEngineManagerOpen] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)

  function changeEngine(engine: 'gemini' | 'local') {
    setActiveEngine(engine)
    localStorage.setItem('clipforge-active-engine', engine)
  }

  function addLog(text: string, level: ProcessLog['level'] = 'info') {
    setProcessLogs(previous => [...previous, { id: Date.now() + Math.random(), time: new Date().toLocaleTimeString('id-ID'), text, level }].slice(-100))
  }

  useEffect(() => () => {
    if (videoUrl) URL.revokeObjectURL(videoUrl)
    if (exportUrl) URL.revokeObjectURL(exportUrl)
  }, [videoUrl, exportUrl])

  function chooseFile(next: File | undefined) {
    if (!next || !next.type.startsWith('video/')) {
      setMessage('Pilih file video yang didukung browser.')
      return
    }
    setFile(next)
    setVideoUrl(URL.createObjectURL(next))
    setExportUrl('')
    setExportName('')
    setAiClips([])
    setAiMessage('')
    setDuration(0)
    setMessage('Video dipilih. Browser sedang membaca informasi durasi…')
    setStart(0)
    setEnd(30)
  }

  async function analyzeWithAI() {
    if (!file || !duration || aiLoading) return
    if (activeEngine === 'local') {
      setAiLoading(true)
      setLogPanelOpen(true)
      setLogPanelMinimized(false)
      setProcessLogs([])
      setAiClips([])
      addLog('Memulai analisis Local AI: Whisper Tiny + Qwen 2.5.')
      setAiMessage('Menyiapkan model AI lokal…')
      try {
        const clips = await analyzeVideoLocally(file, duration, message => {
          setAiMessage(message)
          addLog(message)
        })
        setAiClips(clips)
        setAiMessage('Local AI selesai. ' + clips.length + ' rekomendasi klip ditemukan.')
        addLog('Qwen selesai. ' + clips.length + ' rekomendasi klip ditemukan.', 'success')
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        setAiMessage('Local AI gagal: ' + detail)
        addLog('Local AI gagal: ' + detail, 'error')
      } finally {
        setAiLoading(false)
      }
      return
    }
    setAiLoading(true)
    setLogPanelOpen(true)
    setLogPanelMinimized(false)
    setProcessLogs([])
    addLog('Memulai AI Auto Clip.')
    setAiClips([])
    setAiMessage('Mengekstrak sampel audio secara lokal…')
    try {
      const sampleDuration = Math.min(12, duration)
      const sampleCount = Math.min(24, Math.max(2, Math.ceil(duration / 120)))
      const segments: { startSeconds: number; durationSeconds: number; data: string; frames: { offsetSeconds: number; data: string }[] }[] = []
      for (let index = 0; index < sampleCount; index++) {
        const sampleStart = duration <= sampleDuration ? 0 : (duration - sampleDuration) * index / (sampleCount - 1)
        setAiMessage('Mengambil sampel audio ' + (index + 1) + ' dari ' + sampleCount + '…')
        addLog('Mengambil sampel audio ' + (index + 1) + '/' + sampleCount + '.')
        let wavBuffer: ArrayBuffer | null = null
        try {
          const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
          const target = new BufferTarget()
          const output = new Output({ format: new WavOutputFormat(), target })
          const conversion = await Conversion.init({
            input, output,
            trim: { start: sampleStart, end: Math.min(duration, sampleStart + sampleDuration) },
            tracks: 'primary',
            video: { discard: true },
            audio: { sampleRate: 16000 },
          })
          if (conversion.isValid) {
            await conversion.execute()
            if (target.buffer && target.buffer.byteLength >= 1000) wavBuffer = target.buffer
          }
        } catch {
          // Fall back to the browser's native decoder for codecs Mediabunny cannot decode.
        }
        if (!wavBuffer) {
          setAiMessage('Codec audio perlu decoder browser. Mengambil sampel audio ' + (index + 1) + '…')
          addLog('Codec tidak cocok dengan decoder lokal; memakai decoder browser.', 'info')
          wavBuffer = await captureAudioAsWav(file, sampleStart, Math.min(sampleDuration, duration - sampleStart))
        }
        addLog('Sampel audio ' + (index + 1) + '/' + sampleCount + ' berhasil diekstrak.', 'success')
        setAiMessage('Mengambil frame visual ' + (index + 1) + ' dari ' + sampleCount + '…')
        const frames = await captureVideoFrames(file, sampleStart, Math.min(sampleDuration, duration - sampleStart))
        addLog('Frame visual ' + (index + 1) + '/' + sampleCount + ': ' + frames.length + ' gambar.', 'success')
        segments.push({
          startSeconds: sampleStart,
          durationSeconds: Math.min(sampleDuration, duration - sampleStart),
          data: bufferToBase64(wavBuffer),
          frames,
        })
      }
      setAiMessage('Mengirim sampel audio ke Gemini…')
      addLog('Semua sampel siap. Mengirim audio ke Gemini…')
      const response = await fetch(AI_WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration, audioSegments: segments }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Permintaan AI gagal (' + response.status + ').')
      const clips = Array.isArray(result.clips) ? result.clips as SuggestedClip[] : []
      if (!clips.length) throw new Error('Gemini mengembalikan 0 rekomendasi dari ' + segments.length + ' sampel. Sampel berhasil dikirim, tetapi belum ada momen yang terdeteksi. Coba video dengan audio lebih jelas atau jalankan analisis ulang.')
      addLog('Gemini selesai. ' + clips.length + ' rekomendasi klip ditemukan.', 'success')
      setAiClips(clips)
      setAiMessage('Selesai. Pilih rekomendasi untuk memuat rentang klip.')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      addLog('Analisis gagal: ' + detail, 'error')
      setAiMessage('Analisis gagal: ' + detail)
    } finally {
      if (aiLoading) addLog('Proses AI selesai.')
      setAiLoading(false)
    }
  }

  function useSuggestedClip(clip: SuggestedClip) {
    const safeStart = Math.max(0, Math.min(Number(clip.start), Math.max(0, duration - 0.5)))
    const safeEnd = Math.max(safeStart + 0.5, Math.min(Number(clip.end), duration, safeStart + 180))
    setStart(safeStart)
    setEnd(safeEnd)
    setMessage('Rentang klip AI dimuat. Periksa preview sebelum export.')
    if (videoRef.current) {
      videoRef.current.currentTime = safeStart
      videoRef.current.pause()
    }
  }

  async function exportClip() {
    if (!file) return
    const length = end - start
    if (length <= 0 || length > 180) {
      setMessage('Durasi klip harus lebih dari 0 dan maksimal 180 detik.')
      return
    }

    setLoading(true)
    setLogPanelOpen(true)
    setLogPanelMinimized(false)
    addLog('Memulai proses editor: analisis pembicara, crop dinamis, dan render MP4.')
    setProgress(0)
    setExportUrl('')
    setMessage('Menganalisis audio dan posisi pembicara…')

    try {
      addLog('Mengekstrak audio dan frame sampel dari klip terpilih.')
      const speakerPoints = activeEngine === 'gemini' ? await analyzeSpeakerTrack(file, start, end) : []
      if (activeEngine === 'gemini') {
        addLog('Analisis pembicara selesai. ' + speakerPoints.length + ' titik tracking diterima.', 'success')
      } else {
        addLog('Local AI: crop tengah digunakan. Face tracking lokal belum dipasang.', 'info')
      }
      setMessage('Menyiapkan crop vertikal 9:16…')

      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
      const target = new BufferTarget()
      const output = new Output({ format: new Mp4OutputFormat(), target })
      const canvas = document.createElement('canvas')
      canvas.width = 720
      canvas.height = 1280
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Canvas renderer tidak tersedia di browser ini.')

      const orderedPoints = [...speakerPoints]
        .filter(point => Number.isFinite(point.time) && Number.isFinite(point.centerX))
        .sort((a, b) => a.time - b.time)
      const getCenterX = (time: number) => {
        if (!orderedPoints.length) return 0.5
        if (time <= orderedPoints[0].time) return orderedPoints[0].centerX
        if (time >= orderedPoints[orderedPoints.length - 1].time) return orderedPoints[orderedPoints.length - 1].centerX
        let right = orderedPoints.findIndex(point => point.time >= time)
        if (right <= 0) right = 1
        const leftPoint = orderedPoints[right - 1]
        const rightPoint = orderedPoints[right]
        const span = Math.max(0.001, rightPoint.time - leftPoint.time)
        const amount = Math.max(0, Math.min(1, (time - leftPoint.time) / span))
        return leftPoint.centerX + (rightPoint.centerX - leftPoint.centerX) * amount
      }

      const conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        trim: { start, end },
        video: {
          forceTranscode: true,
          hardwareAcceleration: 'prefer-hardware',
          processedWidth: 720,
          processedHeight: 1280,
          process: sample => {
            const frame = sample.toVideoFrame()
            const sourceWidth = frame.displayWidth
            const sourceHeight = frame.displayHeight
            const cropWidth = Math.min(sourceWidth, sourceHeight * 9 / 16)
            const cropHeight = cropWidth * 16 / 9
            const rawTime = sample.timestamp
            const clipTime = rawTime >= start - 0.05 ? rawTime - start : rawTime
            const centerX = Math.max(0, Math.min(1, getCenterX(clipTime)))
            const left = Math.max(0, Math.min(sourceWidth - cropWidth, centerX * sourceWidth - cropWidth / 2))
            const top = Math.max(0, (sourceHeight - cropHeight) / 2)
            ctx.drawImage(frame, left, top, cropWidth, cropHeight, 0, 0, 720, 1280)
            frame.close()
            return canvas
          },
        },
        copy: { mode: 'preferred' },
      })

      if (!conversion.isValid) {
        const reasons = conversion.discardedTracks.map(track => track.reason).join(', ')
        throw new Error('Track video/audio tidak dapat diproses. ' + reasons)
      }

      conversion.onProgress = value => {
        setProgress(Math.min(99, Math.round(value * 100)))
        const percent = Math.round(value * 100)
        if (percent % 10 === 0) addLog('Render MP4: ' + percent + '%.')
        setMessage('Merender video vertikal dengan speaker tracking…')
      }

      await conversion.execute()
      const buffer = target.buffer
      if (!buffer || buffer.byteLength === 0) throw new Error('File hasil kosong. Coba klip yang lebih pendek.')
      const blob = new Blob([buffer], { type: 'video/mp4' })
      setExportName('clipforge-' + Date.now() + '.mp4')
      setExportUrl(URL.createObjectURL(blob))
      addLog('Render MP4 9:16 dengan crop pembicara berhasil.', 'success')
      setProgress(100)
      setMessage('Editing selesai. Periksa preview MP4, lalu tekan Simpan MP4.')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      addLog('Editing gagal: ' + detail, 'error')
      setMessage('Editing gagal: ' + detail + '. Coba lagi dengan klip lebih pendek atau pastikan video memiliki audio.')
    } finally {
      setLoading(false)
    }
  }

  const clampStart = (v: number) => {
    const n = Math.max(0, Math.min(v, Math.max(0, duration - 1)))
    setStart(n)
    if (end <= n) setEnd(Math.min(duration, n + 1))
  }
  const clampEnd = (v: number) => setEnd(Math.max(start + 0.5, Math.min(v, duration)))

  return <main className="shell">
    <header className="topbar">
      <div className="brand"><div className="brand-icon"><Clapperboard size={21}/></div><div><b>ClipForge</b><small>WEB STUDIO</small></div></div>
      <div style={{display:"flex",alignItems:"center",gap:8}}><button onClick={() => setChatOpen(true)} style={{border:"1px solid #a8ef6866",borderRadius:24,padding:"8px 11px",background:"#a8ef6815",color:"#c8f59e",fontSize:11,fontWeight:700,cursor:"pointer"}}><MessageCircle size={14} style={{verticalAlign:'middle',marginRight:5}}/> Chat Lokal</button><button className="local-pill" onClick={() => setEngineManagerOpen(true)} style={{cursor:"pointer",background:"transparent",color:"inherit"}}><span/> AI ENGINE · {activeEngine === "local" ? "LOCAL" : "GEMINI"} <Settings2 size={13} style={{verticalAlign:"middle",marginLeft:5}}/></button></div>
    </header>

    <section className="hero">
      <div className="eyebrow"><Sparkles size={14}/> VIDEO SHORTS WORKSPACE</div>
      <h1>Turn long videos<br/><em>into great clips.</em></h1>
      <p>Potong video langsung di browser. File tetap diproses di perangkatmu.</p>
    </section>

    <section className="workspace">
      <div className="section-heading"><div><span className="step">01</span><h2>Import video</h2></div><span className="muted">MP4 · MOV · WEBM</span></div>
      <label className="dropzone">
        <input type="file" accept="video/*" onChange={e => chooseFile(e.target.files?.[0])}/>
        <div className="upload-icon"><Upload size={23}/></div>
        <b>{file ? file.name : 'Pilih video dari perangkat'}</b>
        <span>{file ? `${(file.size / (1024 * 1024)).toFixed(0)} MB · Pilih file lain untuk mengganti` : 'Ketuk untuk membuka galeri atau file manager'}</span>
      </label>

      {videoUrl && <div className="editor">
        <div className="section-heading"><div><span className="step">02</span><h2>Preview & trim</h2></div><span className="muted">{duration ? timeLabel(duration) : 'Membaca durasi…'}</span></div>
        <div className="video-frame"><video ref={videoRef} src={videoUrl} controls playsInline preload="metadata" onLoadedMetadata={e => {
          const d = e.currentTarget.duration
          if (Number.isFinite(d) && d > 0) {
            setDuration(d); setEnd(Math.min(30, d))
            setMessage('Video siap. Pilih bagian yang ingin dipotong.')
          } else {
            setMessage('Durasi video tidak terbaca. Coba buka file MP4 lain atau periksa codec video.')
          }
        }} onError={() => setMessage('Browser gagal membaca video ini. File bisa saja memakai codec video yang tidak didukung Firefox.')} /></div>
        <div className="trim-card">
          <div className="trim-title"><Sparkles size={17}/><b>AI Auto Clip</b><span>{activeEngine === "local" ? "Local AI" : "Gemini"}</span></div>
          <p className="engine-ready">{activeEngine === "local" ? "Local AI aktif. Whisper mentranskripsi audio dan Qwen memilih momen; proses berjalan di browser tanpa fallback Gemini." : "Sampel audio dan frame visual diproses di perangkat, lalu dikirim ke Gemini untuk mencari momen lucu."}</p>
          <button className="primary" onClick={analyzeWithAI} disabled={aiLoading || !duration || loading}>
            <Sparkles size={17}/>{aiLoading ? 'Menganalisis…' : 'Cari momen terbaik dengan AI'}
          </button>
          {aiMessage && <p className="notice"><AlertCircle size={15}/>{aiMessage}</p>}
          {aiClips.length > 0 && <div style={{display:'grid',gap:12,marginTop:14}}>
            {aiClips.map((clip,index) => <div key={index} style={{border:'1px solid var(--line, #dedede)',borderRadius:12,padding:12}}>
              <b>{index + 1}. {clip.title}</b>
              <div style={{fontSize:13,opacity:.8,marginTop:5}}>{timeLabel(clip.start)} – {timeLabel(clip.end)} · {timeLabel(clip.end - clip.start)}{clip.category ? ' · ' + clip.category : ''}{typeof clip.score === 'number' ? ' · Skor ' + clip.score + '/100' : ''}</div>
              {clip.reason && <p style={{fontSize:13,margin:'7px 0'}}>{clip.reason}</p>}
              {clip.hook && <p style={{fontSize:13,margin:'5px 0',fontStyle:'italic'}}>Hook: {clip.hook}</p>}
              <button className="primary" style={{marginTop:8}} onClick={() => useSuggestedClip(clip)}>Pakai klip ini</button>
            </div>)}
          </div>}
        </div>

        

        <div className="trim-card">
          <div className="trim-title"><Scissors size={17}/><b>Clip range</b><span>{timeLabel(end-start)} selected</span></div>
          <div className="range-row"><label>Mulai <strong>{timeLabel(start)}</strong></label><input type="range" min="0" max={Math.max(1, duration)} step=".1" value={start} onChange={e => clampStart(Number(e.target.value))}/></div>
          <div className="range-row"><label>Akhir <strong>{timeLabel(end)}</strong></label><input type="range" min={start + .5} max={Math.max(start + .5, duration)} step=".1" value={Math.min(end, Math.max(start + .5, duration))} onChange={e => clampEnd(Number(e.target.value))}/></div>
          <div className="time-inputs">
            <label>Start (detik)<input type="number" min="0" max={duration} value={start} onChange={e => clampStart(Number(e.target.value))}/></label>
            <label>End (detik)<input type="number" min="0" max={duration} value={end} onChange={e => clampEnd(Number(e.target.value))}/></label>
          </div>
          <button className="primary" onClick={exportClip} disabled={loading || !duration}><Scissors size={17}/>{loading ? 'Mengedit video…' : 'Ekspor MP4 · Mulai editing'}</button>
          {loading && <div className="progress"><div style={{width: `${progress}%`}}/></div>}
          {exportUrl && <div className="result"><video src={exportUrl} controls playsInline/><a className="download" href={exportUrl} download={exportName}><Download size={17}/> Simpan MP4</a></div>}
          {message && <p className="notice"><AlertCircle size={15}/>{message}</p>}
          <p className="engine-ready">{activeEngine === 'gemini' ? 'Audio dan frame dianalisis untuk speaker tracking. Crop 9:16 dirender langsung ke MP4.' : 'Local AI memakai crop tengah. Render 9:16 tetap dilakukan langsung di browser; face tracking lokal belum tersedia.'}</p>
        </div>
      </div>}

      {!videoUrl && <div className="feature-grid">
        <div><Film/><b>Local processing</b><span>Video tidak diunggah ke server.</span></div>
        <div><Clock3/><b>Quick trimming</b><span>Tentukan awal dan akhir klip.</span></div>
        <div><Smartphone/><b>Mobile friendly</b><span>Dirancang untuk layar HP.</span></div>
      </div>}
    </section>

    <section className="coming">
      <div className="coming-head"><Sparkles size={18}/><b>AI CLIP ASSISTANT</b><span>GEMINI BETA</span></div>
      <h3>Temukan momen terbaik secara otomatis.</h3>
      <p>AI menganalisis sampel audio dan gambar pilihan. Video asli tetap berada di perangkatmu.</p>
      <div className="coming-items"><span><Scissors size={15}/> AI Auto Clip</span><span><Film size={15}/> Smart Director · hard cut</span><span><Smartphone size={15}/> Format 9:16 dipertahankan</span></div>
    </section>
    <div style={{position:'fixed',right:14,bottom:14,zIndex:50,width:logPanelOpen ? 'min(390px, calc(100vw - 28px))' : 'auto',fontFamily:'inherit'}}>
      {!logPanelOpen ? <button onClick={() => { setLogPanelOpen(true); setLogPanelMinimized(false) }} style={{border:0,borderRadius:999,padding:'11px 16px',background:'#20252d',color:'#fff',boxShadow:'0 4px 18px #0003',fontWeight:700,cursor:'pointer'}}>☷ Progres & Log {processLogs.length ? '(' + processLogs.length + ')' : ''}</button> : <div style={{background:'var(--panel, #fff)',color:'var(--text, #20252d)',border:'1px solid var(--line, #d9dce2)',borderRadius:14,boxShadow:'0 8px 30px #0003',overflow:'hidden'}}>
        <div style={{display:'flex',alignItems:'center',gap:8,padding:'11px 12px',background:'var(--surface, #f3f4f6)'}}>
          <b style={{flex:1,fontSize:14}}>☷ Progres & Log</b>
          <span style={{fontSize:11,opacity:.65}}>{processLogs.length} log</span>
          <button aria-label="Minimalkan panel log" title="Minimalkan" onClick={() => setLogPanelMinimized(v => !v)} style={{border:0,background:'transparent',fontSize:18,padding:'2px 7px',cursor:'pointer'}}>{logPanelMinimized ? '▢' : '−'}</button>
          <button aria-label="Tutup panel log" title="Tutup" onClick={() => setLogPanelOpen(false)} style={{border:0,background:'transparent',fontSize:18,padding:'2px 7px',cursor:'pointer'}}>×</button>
        </div>
        {!logPanelMinimized && <div style={{maxHeight:230,overflowY:'auto',padding:'9px 12px',fontSize:12}}>
          {processLogs.length === 0 ? <span style={{opacity:.6}}>Belum ada aktivitas. Log akan muncul saat proses dimulai.</span> : processLogs.map(item => <div key={item.id} style={{display:'flex',gap:8,padding:'5px 0',borderBottom:'1px solid var(--line, #eee)',color:item.level === 'error' ? '#d33' : item.level === 'success' ? '#16834a' : 'inherit'}}>
            <span style={{opacity:.55,whiteSpace:'nowrap'}}>{item.time}</span><span>{item.text}</span>
          </div>)}
        </div>}
        {!logPanelMinimized && <div style={{display:'flex',justifyContent:'space-between',padding:'7px 12px',borderTop:'1px solid var(--line, #ddd)'}}>
          <button onClick={() => setProcessLogs([])} style={{border:0,background:'transparent',fontSize:12,cursor:'pointer'}}>Bersihkan log</button>
          <span style={{fontSize:11,opacity:.6}}>Maks. 100 aktivitas</span>
        </div>}
      </div>}
    </div>
    <footer>CLIPFORGE WEB <span>•</span> Built for creators</footer>
    {engineManagerOpen && <EngineManager activeEngine={activeEngine} onEngineChange={changeEngine} onClose={() => setEngineManagerOpen(false)} />}
    {chatOpen && <ChatAssistant onClose={() => setChatOpen(false)} />}
  </main>
}
