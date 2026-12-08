import { useEffect, useRef, useState } from 'react'
import { Cpu, Cloud, Download, CheckCircle2, AlertCircle, Trash2, X, Zap, HardDrive, BrainCircuit, Mic, ScanFace, RefreshCw } from 'lucide-react'

type EngineName = 'gemini' | 'local'
type WorkerMessage = { type: string; status?: string; message?: string; progress?: any; answer?: string }
type Props = { activeEngine: EngineName; onEngineChange: (engine: EngineName) => void; onClose: () => void }

const MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct'
const STORAGE_KEY = 'clipforge-local-model-qwen25-05b'

function formatProgress(value: any): string {
  if (!value || typeof value !== 'object') return ''
  if (typeof value.progress === 'number') return Math.max(0, Math.min(100, Math.round(value.progress))) + '%'
  if (typeof value.loaded === 'number' && typeof value.total === 'number' && value.total > 0) {
    return Math.round(value.loaded / value.total * 100) + '%'
  }
  return typeof value.file === 'string' ? value.file : ''
}

export default function EngineManager({ activeEngine, onEngineChange, onClose }: Props) {
  const workerRef = useRef<Worker | null>(null)
  const [modelReady, setModelReady] = useState(() => localStorage.getItem(STORAGE_KEY) === 'ready')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState('Model belum diunduh')
  const [detail, setDetail] = useState('')
  const [testResult, setTestResult] = useState('')
  const [gpu, setGpu] = useState<'checking' | 'available' | 'unavailable'>('checking')

  useEffect(() => {
    setGpu('gpu' in navigator ? 'available' : 'unavailable')
    return () => workerRef.current?.terminate()
  }, [])

  function startWorker(type: 'install' | 'test') {
    if (busy) return
    setBusy(true)
    setDetail('')
    setTestResult('')
    const worker = new Worker(new URL('./localModel.worker.ts', import.meta.url), { type: 'module' })
    workerRef.current?.terminate()
    workerRef.current = worker
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const data = event.data
      if (data.type === 'progress') {
        const percent = formatProgress(data.progress)
        if (percent.endsWith('%')) setProgress(Number(percent.slice(0, -1)))
        if (percent) setDetail(percent)
      } else if (data.type === 'status') {
        setStatus(data.message || data.status || 'Memproses…')
        if (data.status === 'installed') {
          setModelReady(true)
          localStorage.setItem(STORAGE_KEY, 'ready')
          setProgress(100)
          setBusy(false)
        }
      } else if (data.type === 'test-result') {
        setTestResult(data.answer || 'Model memberi respons kosong.')
        setStatus('Uji model berhasil')
        setBusy(false)
      } else if (data.type === 'error') {
        setStatus('Proses gagal')
        setDetail(data.message || 'Terjadi kesalahan saat memuat model.')
        setBusy(false)
      }
    }
    worker.onerror = event => {
      setStatus('Worker gagal dijalankan')
      setDetail(event.message || 'Browser tidak dapat menjalankan worker model.')
      setBusy(false)
    }
    worker.postMessage({ type })
  }

  function testModel() {
    if (!modelReady) return
    startWorker('test')
  }

  function resetLocalStatus() {
    setModelReady(false)
    setProgress(0)
    setStatus('Status lokal direset')
    setDetail('Catatan: file model di Cache API browser tidak dihapus oleh tombol ini. Hapus data situs dari pengaturan browser untuk mengosongkan cache model.')
    localStorage.removeItem(STORAGE_KEY)
    setTestResult('')
  }

  return <div style={overlay} role="dialog" aria-modal="true" aria-label="AI Engine Manager">
    <section style={panel}>
      <header style={header}>
        <div><div style={{display:'flex',alignItems:'center',gap:9}}><BrainCircuit size={22}/><strong style={{fontSize:19}}>AI Engine Manager</strong></div><p style={muted}>Pilih engine dan kelola model AI di browser.</p></div>
        <button onClick={onClose} style={iconButton} aria-label="Tutup"><X size={20}/></button>
      </header>

      <div style={sectionLabel}>PILIH ENGINE ANALISIS</div>
      <div style={{display:'grid',gap:10}}>
        <button onClick={() => onEngineChange('gemini')} style={engineCard(activeEngine === 'gemini')}>
          <Cloud size={22}/><span style={{flex:1,textAlign:'left'}}><b>Gemini AI · Cloud</b><small style={small}>Engine lama · memakai API dan kuota Gemini</small></span>{activeEngine === 'gemini' && <CheckCircle2 color="#a8ef68"/>}
        </button>
        <button onClick={() => onEngineChange('local')} style={engineCard(activeEngine === 'local')}>
          <Cpu size={22}/><span style={{flex:1,textAlign:'left'}}><b>Local AI · Browser</b><small style={small}>Model diproses di perangkat setelah diunduh</small></span>{activeEngine === 'local' && <CheckCircle2 color="#a8ef68"/>}
        </button>
      </div>

      <div style={{...sectionLabel,marginTop:24}}>MODEL LOKAL</div>
      <article style={modelCard}>
        <div style={{display:'flex',alignItems:'flex-start',gap:12}}>
          <div style={modelIcon}><Cpu size={23}/></div>
          <div style={{flex:1,minWidth:0}}>
            <div style={{display:'flex',gap:7,flexWrap:'wrap',alignItems:'center'}}><b>Qwen 2.5 · 0.5B Instruct</b><span style={tag}>MODEL UTAMA</span></div>
            <p style={muted}>Model bahasa untuk memahami transkrip dan menyusun rekomendasi klip.</p>
            <p style={modelMeta}>Repo: {MODEL_ID}</p>
            <p style={modelMeta}>Format: ONNX · quantization Q4 · WebGPU dengan fallback WASM</p>
            <p style={modelMeta}>Ukuran: ditentukan oleh file model saat diunduh; perlu ruang tambahan untuk cache dan memori kerja.</p>
          </div>
        </div>
        <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',marginTop:14}}>
          <span style={{fontSize:12,color:modelReady?'#a8ef68':'#aab4c8'}}>{modelReady ? 'Tercatat pernah dimuat' : 'Belum dimuat'}</span>
          <span style={modelMeta}>WebGPU: {gpu === 'checking' ? 'memeriksa…' : gpu === 'available' ? 'tersedia' : 'tidak terdeteksi'}</span>
        </div>
        {busy && <div style={{marginTop:12}}><div style={{height:6,background:'#30394b',borderRadius:8,overflow:'hidden'}}><div style={{height:'100%',width:progress+'%',background:'#a8ef68',transition:'width .2s'}}/></div><p style={modelMeta}>{status} {detail}</p></div>}
        {!busy && <p style={{...modelMeta,marginTop:10}}>{status}</p>}
        {detail && !busy && <p style={{...modelMeta,color:'#f4c879'}}>{detail}</p>}
        <div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:13}}>
          <button className="primary" style={{flex:1,minWidth:140}} onClick={() => startWorker('install')} disabled={busy}>
            <Download size={16}/>{busy ? 'Memproses…' : modelReady ? 'Muat / periksa model' : 'Unduh & muat model'}
          </button>
          <button className="secondary-engine" onClick={testModel} disabled={busy || !modelReady}><Zap size={15}/> Test model</button>
        </div>
        {testResult && <div style={resultBox}><b>Hasil uji lokal</b><p>{testResult}</p></div>}
      </article>

      <div style={sectionLabel}>MODEL PENDUKUNG · RENCANA BERIKUTNYA</div>
      <div style={plannedCard}><Mic size={19}/><span><b>Whisper Tiny Multilingual</b><small style={small}>Transkripsi audio bahasa Indonesia · belum tersedia untuk instalasi pada tahap ini.</small></span><span style={tagMuted}>SEGERA</span></div>
      <div style={plannedCard}><ScanFace size={19}/><span><b>Face Detection</b><small style={small}>Deteksi wajah untuk crop pembicara · modul terpisah, bukan LLM.</small></span><span style={tagMuted}>SEGERA</span></div>

      <div style={notice}><AlertCircle size={17}/><span>Unduhan pertama memerlukan internet. Setelah file model masuk cache browser, model dapat dimuat kembali tanpa mengunduh ulang selama cache tidak dihapus browser. Memilih Local AI belum otomatis mengalihkan analisis video sampai integrasi analyzer selesai.</span></div>
      <footer style={footer}>
        <button onClick={resetLocalStatus} style={resetButton}><Trash2 size={14}/> Reset status lokal</button>
        <span><HardDrive size={13}/> Cache browser</span>
      </footer>
    </section>
  </div>
}

const overlay: React.CSSProperties = { position:'fixed',inset:0,zIndex:1000,background:'#05070bd9',display:'flex',alignItems:'center',justifyContent:'center',padding:12,overflowY:'auto' }
const panel: React.CSSProperties = { width:'min(680px,100%)',maxHeight:'min(92vh,900px)',overflowY:'auto',background:'#171d29',color:'#eef0f6',border:'1px solid #ffffff20',borderRadius:18,padding:20,boxShadow:'0 20px 70px #0009' }
const header: React.CSSProperties = { display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:12,marginBottom:22 }
const muted: React.CSSProperties = { color:'#929db2',fontSize:12,lineHeight:1.5,margin:'7px 0 0' }
const small: React.CSSProperties = { display:'block',fontSize:11,color:'#929db2',lineHeight:1.5,marginTop:4 }
const sectionLabel: React.CSSProperties = { font:'10px "DM Mono",monospace',letterSpacing:1.4,color:'#a8ef68',marginBottom:10 }
const iconButton: React.CSSProperties = { border:0,background:'#ffffff12',color:'#fff',borderRadius:9,padding:8,cursor:'pointer' }
const engineCard = (selected:boolean): React.CSSProperties => ({ display:'flex',alignItems:'center',gap:12,padding:14,borderRadius:12,border:selected?'1px solid #a8ef68':'1px solid #ffffff1c',background:selected?'#a8ef6812':'#111722',color:'#eef0f6',cursor:'pointer',width:'100%' })
const modelCard: React.CSSProperties = { padding:15,border:'1px solid #ffffff20',borderRadius:14,background:'#111722' }
const modelIcon: React.CSSProperties = { width:44,height:44,borderRadius:12,background:'#a8ef6818',color:'#a8ef68',display:'grid',placeItems:'center',flexShrink:0 }
const modelMeta: React.CSSProperties = { color:'#8995aa',fontSize:10,lineHeight:1.5,margin:'5px 0 0',overflowWrap:'anywhere' }
const tag: React.CSSProperties = { fontSize:8,letterSpacing:1,padding:'4px 6px',borderRadius:5,color:'#a8ef68',background:'#a8ef6818' }
const tagMuted: React.CSSProperties = { fontSize:8,letterSpacing:1,padding:'4px 6px',borderRadius:5,color:'#aab4c8',background:'#ffffff12',whiteSpace:'nowrap' }
const plannedCard: React.CSSProperties = { display:'flex',alignItems:'center',gap:12,padding:12,border:'1px solid #ffffff12',borderRadius:11,marginTop:8,color:'#aab4c8' }
const notice: React.CSSProperties = { display:'flex',gap:9,alignItems:'flex-start',padding:12,marginTop:18,borderRadius:10,background:'#f4c87912',color:'#e7c987',fontSize:11,lineHeight:1.55 }
const resultBox: React.CSSProperties = { marginTop:12,padding:12,borderRadius:10,background:'#a8ef6810',fontSize:12,lineHeight:1.5,overflowWrap:'anywhere' }
const footer: React.CSSProperties = { display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,marginTop:16,color:'#8995aa',fontSize:10 }
const resetButton: React.CSSProperties = { display:'flex',alignItems:'center',gap:6,border:0,background:'transparent',color:'#c5cbd6',fontSize:11,cursor:'pointer' }
