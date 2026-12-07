import { useEffect, useRef, useState } from 'react'
import { Clapperboard, Upload, Scissors, Download, Sparkles, Captions, Smartphone, Film, Clock3, AlertCircle } from 'lucide-react'

function timeLabel(value: number) {
  if (!Number.isFinite(value)) return '00:00'
  const s = Math.max(0, Math.floor(value))
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
    .filter((v, i) => i === 0 || v > 0 || (i === 2 && s >= 3600))
    .map(v => String(v).padStart(2, '0')).join(':')
}

function supportedRecordingType() {
  if (typeof MediaRecorder === 'undefined') return ''
  const candidates = [
    'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || ''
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
    setDuration(0)
    setMessage('Video dipilih. Browser sedang membaca informasi durasi…')
    setStart(0)
    setEnd(30)
  }

  async function exportClip() {
    const video = videoRef.current
    if (!file || !video) return
    const length = end - start
    if (length <= 0 || length > 180) {
      setMessage('Durasi klip harus lebih dari 0 dan maksimal 180 detik.')
      return
    }
    const captureStream = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream
    if (!captureStream) {
      setMessage('Browser ini belum mendukung perekaman video langsung. Coba Chrome versi terbaru.')
      return
    }
    const mimeType = supportedRecordingType()
    if (!mimeType) {
      setMessage('Browser tidak menyediakan format rekaman yang didukung.')
      return
    }

    setLoading(true)
    setProgress(0)
    setExportUrl('')
    setMessage('Menyiapkan rekaman klip…')
    const oldControls = video.controls
    const oldTime = video.currentTime
    try {
      video.pause()
      video.controls = false
      if (Math.abs(video.currentTime - start) > 0.05) {
        await new Promise<void>((resolve, reject) => {
          const onSeeked = () => { cleanup(); resolve() }
          const onError = () => { cleanup(); reject(new Error('Gagal berpindah ke titik awal klip.')) }
          const cleanup = () => {
            video.removeEventListener('seeked', onSeeked)
            video.removeEventListener('error', onError)
          }
          video.addEventListener('seeked', onSeeked, { once: true })
          video.addEventListener('error', onError, { once: true })
          video.currentTime = start
        })
      }

      const stream = captureStream.call(video)
      if (!stream.getVideoTracks().length) throw new Error('Browser tidak berhasil menangkap video.')
      const recorder = new MediaRecorder(stream, { mimeType })
      const chunks: BlobPart[] = []
      const recorded = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = event => {
          if (event.data.size > 0) chunks.push(event.data)
        }
        recorder.onerror = () => reject(new Error('Perekaman terhenti. Coba ulangi klip.'))
        recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }))
      })

      recorder.start(500)
      await video.play()
      setMessage('Merekam bagian yang dipilih secara langsung…')
      await new Promise<void>((resolve, reject) => {
        const check = () => {
          const elapsed = Math.max(0, video.currentTime - start)
          setProgress(Math.min(99, Math.round((elapsed / length) * 100)))
          if (video.currentTime >= end || video.ended) {
            clearInterval(timer)
            if (recorder.state === 'recording') recorder.stop()
            video.pause()
            resolve()
          } else if (video.paused) {
            clearInterval(timer)
            if (recorder.state === 'recording') recorder.stop()
            reject(new Error('Pemutaran video terhenti sebelum klip selesai. Coba ulangi atau pilih bagian lain.'))
          }
        }
        const timer = window.setInterval(check, 100)
        check()
      })
      const blob = await recorded
      if (!blob.size) throw new Error('Hasil rekaman kosong. Browser mungkin tidak mendukung format ini.')
      const ext = blob.type.includes('mp4') ? 'mp4' : 'webm'
      setExportName(`clipforge-${Date.now()}.${ext}`)
      setExportUrl(URL.createObjectURL(blob))
      setProgress(100)
      setMessage(ext === 'mp4'
        ? 'Klip berhasil direkam sebagai MP4. Periksa hasilnya sebelum menyimpan.'
        : 'Klip berhasil direkam sebagai WebM. Browser ini belum mendukung export MP4 langsung.')
    } catch (error) {
      setMessage(`Export gagal: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      video.pause()
      video.controls = oldControls
      try { video.currentTime = Math.min(oldTime, Math.max(0, duration - 0.1)) } catch {}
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
      <span className="local-pill"><span/> LOCAL EDITOR</span>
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
        }} onError={() => setMessage('Browser gagal membaca video ini. File bisa saja memakai codec yang tidak didukung Chrome, meskipun dapat diputar di Galeri.')}/></div>
        <div className="trim-card">
          <div className="trim-title"><Scissors size={17}/><b>Clip range</b><span>{timeLabel(end-start)} selected</span></div>
          <div className="range-row"><label>Mulai <strong>{timeLabel(start)}</strong></label><input type="range" min="0" max={Math.max(1, duration)} step=".1" value={start} onChange={e => clampStart(Number(e.target.value))}/></div>
          <div className="range-row"><label>Akhir <strong>{timeLabel(end)}</strong></label><input type="range" min={start + .5} max={Math.max(start + .5, duration)} step=".1" value={Math.min(end, Math.max(start + .5, duration))} onChange={e => clampEnd(Number(e.target.value))}/></div>
          <div className="time-inputs">
            <label>Start (detik)<input type="number" min="0" max={duration} value={start} onChange={e => clampStart(Number(e.target.value))}/></label>
            <label>End (detik)<input type="number" min="0" max={duration} value={end} onChange={e => clampEnd(Number(e.target.value))}/></label>
          </div>
          <button className="primary" onClick={exportClip} disabled={loading || !duration}><Scissors size={17}/>{loading ? 'Merekam klip…' : 'Export clip'}</button>
          {loading && <div className="progress"><div style={{width: `${progress}%`}}/></div>}
          {exportUrl && <div className="result"><video src={exportUrl} controls playsInline/><a className="download" href={exportUrl} download={exportName}><Download size={17}/> Simpan {exportName.endsWith('.mp4') ? 'MP4' : 'WebM'}</a></div>}
          {message && <p className="notice"><AlertCircle size={15}/>{message}</p>}
          <p className="engine-ready">Mode hemat memori: merekam hanya bagian klip yang dipilih, tanpa memuat seluruh file ke FFmpeg.</p>
        </div>
      </div>}

      {!videoUrl && <div className="feature-grid">
        <div><Film/><b>Local processing</b><span>Video tidak diunggah ke server.</span></div>
        <div><Clock3/><b>Quick trimming</b><span>Tentukan awal dan akhir klip.</span></div>
        <div><Smartphone/><b>Mobile friendly</b><span>Dirancang untuk layar HP.</span></div>
      </div>}
    </section>

    <section className="coming">
      <div className="coming-head"><Sparkles size={18}/><b>AI CLIP ASSISTANT</b><span>COMING NEXT</span></div>
      <h3>Temukan momen terbaik secara otomatis.</h3>
      <p>Integrasi Gemini akan ditambahkan melalui API proxy agar API key tidak ditanam di browser.</p>
      <div className="coming-items"><span><Captions size={15}/> Auto subtitle</span><span><Scissors size={15}/> Smart clip suggestions</span><span><Smartphone size={15}/> 9:16 reframing</span></div>
    </section>
    <footer>CLIPFORGE WEB <span>•</span> Built for creators</footer>
  </main>
}
