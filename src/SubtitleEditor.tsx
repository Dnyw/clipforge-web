import { useState } from 'react'
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Output, WavOutputFormat } from 'mediabunny'
import { Captions, Download, LoaderCircle } from 'lucide-react'

type SubtitleLine = { start: number; end: number; text: string }

const WORKER_URL = 'https://clipforge-ai.deniiw78.workers.dev/'

function toBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)))
  }
  return btoa(binary)
}

function srtTime(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor((ms % 3600000) / 60000)
  const secs = Math.floor((ms % 60000) / 1000)
  const millis = ms % 1000
  return [hours, minutes, secs].map(v => String(v).padStart(2, '0')).join(':') + ',' + String(millis).padStart(3, '0')
}

export default function SubtitleEditor({ file, duration, clipStart, clipEnd, onLinesChange }: { file: File; duration: number; clipStart: number; clipEnd: number; onLinesChange: (lines: SubtitleLine[]) => void }) {
  const [lines, setLines] = useState<SubtitleLine[]>([])
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')

  async function transcribe() {
    if (busy) return
    setBusy(true)
    setError('')
    setLines([])
    const collected: SubtitleLine[] = []
    const rangeStart = Math.max(0, Math.min(clipStart, duration))
    const rangeEnd = Math.max(rangeStart, Math.min(clipEnd, duration))
    const selectedDuration = rangeEnd - rangeStart
    if (selectedDuration < 0.5) { setError('Pilih rentang klip terlebih dahulu.'); setBusy(false); return }
    const chunkSeconds = 60
    const count = Math.ceil(selectedDuration / chunkSeconds)
    try {
      for (let index = 0; index < count; index++) {
        const startSeconds = rangeStart + index * chunkSeconds
        const endSeconds = Math.min(rangeEnd, startSeconds + chunkSeconds)
        setProgress('Menyiapkan audio ' + (index + 1) + '/' + count + '…')
        const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
        const target = new BufferTarget()
        const output = new Output({ format: new WavOutputFormat(), target })
        const conversion = await Conversion.init({
          input, output,
          trim: { start: startSeconds, end: endSeconds },
          tracks: 'primary',
          video: { discard: true },
          audio: { sampleRate: 16000 },
        })
        if (!conversion.isValid) throw new Error('Audio video tidak dapat diekstrak pada bagian ' + (index + 1) + '.')
        await conversion.execute()
        if (!target.buffer || target.buffer.byteLength < 1000) throw new Error('Sampel audio kosong pada bagian ' + (index + 1) + '.')
        setProgress('Transkripsi online ' + (index + 1) + '/' + count + '…')
        const response = await fetch(WORKER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'transcribe',
            startSeconds,
            durationSeconds: endSeconds - startSeconds,
            data: toBase64(target.buffer),
          }),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Transkripsi gagal (' + response.status + ').')
        const chunkLines = Array.isArray(result.lines) ? result.lines : []
        for (const line of chunkLines) {
          const start = startSeconds + Math.max(0, Math.min(endSeconds - startSeconds, Number(line.start) || 0))
          const end = startSeconds + Math.max(0, Math.min(endSeconds - startSeconds, Number(line.end) || 0))
          const text = String(line.text || '').trim()
          if (text && end > start) collected.push({ start, end, text })
        }
        setLines([...collected])
        onLinesChange([...collected])
      }
      setProgress('Selesai. ' + collected.length + ' baris subtitle ditemukan.')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setProgress('')
    } finally {
      setBusy(false)
    }
  }

  function updateLine(index: number, text: string) {
    setLines(previous => { const next = previous.map((line, i) => i === index ? { ...line, text } : line); onLinesChange(next); return next })
  }

  function downloadSrt() {
    const content = lines.map((line, index) =>
      (index + 1) + '\n' + srtTime(Math.max(0, line.start - clipStart)) + ' --> ' + srtTime(Math.max(0, line.end - clipStart)) + '\n' + line.text
    ).join('\n\n') + '\n'
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'clipforge-subtitle.srt'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return <section className="trim-card">
    <div className="trim-title"><Captions size={17}/><b>Auto Subtitle</b><span>Gemini Online</span></div>
    <p className="engine-ready">Transkripsi hanya untuk rentang klip terpilih ({srtTime(clipStart)}–{srtTime(clipEnd)}). Hasil disinkronkan ke preview dan SRT memakai waktu mulai dari 00:00.</p>
    <button className="primary" onClick={transcribe} disabled={busy || !duration}>
      {busy ? <LoaderCircle size={17} className="spin"/> : <Captions size={17}/>}
      {busy ? 'Membuat subtitle…' : 'Buat subtitle otomatis'}
    </button>
    {progress && <p className="notice">{progress}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
    {lines.length > 0 && <>
      <div className="subtitle-toolbar"><b>{lines.length} baris subtitle</b><button className="download" onClick={downloadSrt}><Download size={16}/> Ekspor SRT klip</button></div>
      <div className="subtitle-list">
        {lines.map((line, index) => <label className="subtitle-line" key={index}>
          <span>{srtTime(line.start)} – {srtTime(line.end)}</span>
          <textarea value={line.text} onChange={event => updateLine(index, event.target.value)} rows={2}/>
        </label>)}
      </div>
    </>}
  </section>
}
