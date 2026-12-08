import { useEffect, useRef, useState } from 'react'
import { Cpu, Cloud, Download, CheckCircle2, AlertCircle, X, Zap, HardDrive, BrainCircuit, Mic, ScanFace } from 'lucide-react'

type EngineName = 'gemini' | 'local'
type Props = { activeEngine: EngineName; onEngineChange: (engine: EngineName) => void; onClose: () => void }
type Reply = { id: number; type: string; status?: string; message?: string; progress?: any; answer?: string; device?: string }

const LLM_ID = 'onnx-community/Qwen2.5-0.5B-Instruct'
const ASR_ID = 'onnx-community/whisper-tiny'
const LITE_KEY = 'clipforge-model-qwen25-05b-q4f16-ready'
const FULL_KEY = 'clipforge-model-qwen25-05b-ready'
const MODEL_CHOICE_KEY = 'clipforge-local-llm-variant'
const ASR_KEY = 'clipforge-model-whisper-tiny-ready'

export default function EngineManager({ activeEngine, onEngineChange, onClose }: Props) {
  const workerRef = useRef<Worker | null>(null)
  const [selectedModel, setSelectedModel] = useState<'lite' | 'full'>(() => localStorage.getItem(MODEL_CHOICE_KEY) === 'full' ? 'full' : 'lite')
  const [liteReady, setLiteReady] = useState(() => localStorage.getItem(LITE_KEY) === 'ready')
  const [fullReady, setFullReady] = useState(() => localStorage.getItem(FULL_KEY) === 'ready')
  const llmReady = selectedModel === 'lite' ? liteReady : fullReady
  const [asrReady, setAsrReady] = useState(() => localStorage.getItem(ASR_KEY) === 'ready')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [status, setStatus] = useState('Belum ada model yang dimuat')
  const [detail, setDetail] = useState('')
  const [testResult, setTestResult] = useState('')
  const [task, setTask] = useState<'load-llm' | 'load-asr' | 'test-llm' | null>(null)
  const [gpu, setGpu] = useState<'checking' | 'available' | 'unavailable'>('checking')

  useEffect(() => {
    setGpu('gpu' in navigator ? 'available' : 'unavailable')
    return () => workerRef.current?.terminate()
  }, [])

  function run(type: 'load-llm' | 'load-asr' | 'test-llm') {
    if (busy) return
    setBusy(true)
    setTask(type)
    setDetail('')
    setProgress('')
    setTestResult('')
    const worker = new Worker(new URL('../engines/localModel.worker.ts', import.meta.url), { type: 'module' })
    workerRef.current?.terminate()
    workerRef.current = worker
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const data = event.data
      if (data.type === 'progress') {
        const p = data.progress
        setProgress(typeof p?.progress === 'number' ? Math.round(p.progress) + '%' : typeof p?.file === 'string' ? p.file : 'Mengunduh file model…')
      } else if (data.type === 'status') {
        setStatus(data.message || 'Memuat model…')
      } else if (data.type === 'done') {
        if (type === 'load-llm') {
          if (selectedModel === 'lite') {
            setLiteReady(true)
            localStorage.setItem(LITE_KEY, 'ready')
          } else {
            setFullReady(true)
            localStorage.setItem(FULL_KEY, 'ready')
          }
        }
        if (type === 'load-asr') {
          setAsrReady(true)
          localStorage.setItem(ASR_KEY, 'ready')
        }
        setStatus(data.message || 'Model berhasil dimuat.')
        setDetail('Backend: ' + (data.device || 'WASM/CPU'))
        setBusy(false)
      } else if (data.type === 'test-result') {
        setTestResult(data.answer || 'Model memberi respons kosong.')
        setStatus('Uji inferensi berhasil · ' + (data.device || 'lokal'))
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
    worker.postMessage({ id: 1, type, variant: selectedModel })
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
          <Cloud size={22}/><span style={{flex:1,textAlign:'left'}}><b>Gemini AI · Cloud</b><small style={small}>Engine lama · memakai koneksi dan kuota Gemini</small></span>{activeEngine === 'gemini' && <CheckCircle2 color="#a8ef68"/>}
        </button>
        <button onClick={() => onEngineChange('local')} style={engineCard(activeEngine === 'local')}>
          <Cpu size={22}/><span style={{flex:1,textAlign:'left'}}><b>Local AI · Browser</b><small style={small}>Transkripsi dan rekomendasi diproses di perangkat</small></span>{activeEngine === 'local' && <CheckCircle2 color="#a8ef68"/>}
        </button>
      </div>

      <div style={{...sectionLabel,marginTop:24}}>MODEL YANG DAPAT DIUNDUH</div>
      <div style={{display:'grid',gap:10}}>
        <article style={{...modelCard,border:selectedModel === 'lite'?'1px solid #a8ef68':'1px solid #ffffff20'}}>
          <div style={modelTop}><Cpu size={22}/><div style={{flex:1}}><b>Qwen Lite · 0.5B · Q4F16</b><small style={small}>Pilihan default · file bobot sekitar 483 MB · WebGPU</small></div>{liteReady && <CheckCircle2 color="#a8ef68"/>}</div>
          <p style={modelMeta}>Repo: {LLM_ID}</p>
          <p style={modelMeta}>Varian lebih ringan dari Qwen yang sama. <a href="https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/blob/main/onnx/model_q4f16.onnx" target="_blank" rel="noreferrer" style={link}>Detail file</a></p>
          <div style={row}><span style={modelMeta}>Status: {liteReady ? 'pernah berhasil dimuat' : 'belum dimuat'}</span><button className="secondary-engine" disabled={busy} onClick={() => { setSelectedModel('lite'); localStorage.setItem(MODEL_CHOICE_KEY,'lite') }}>{selectedModel === 'lite' ? 'Dipilih' : 'Pilih Lite'}</button></div>
        </article>
        <article style={{...modelCard,border:selectedModel === 'full'?'1px solid #a8ef68':'1px solid #ffffff20'}}>
          <div style={modelTop}><Cpu size={22}/><div style={{flex:1}}><b>Qwen Original · 0.5B · Q4</b><small style={small}>Model lama · file bobot sekitar 786 MB · WebGPU/WASM</small></div>{fullReady && <CheckCircle2 color="#a8ef68"/>}</div>
          <p style={modelMeta}>Repo: {LLM_ID}</p>
          <p style={modelMeta}>Tetap tersedia sebagai opsi cadangan. <a href="https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/blob/main/onnx/model_q4.onnx" target="_blank" rel="noreferrer" style={link}>Detail file</a></p>
          <div style={row}><span style={modelMeta}>Status: {fullReady ? 'pernah berhasil dimuat' : 'belum dimuat'}</span><button className="secondary-engine" disabled={busy} onClick={() => { setSelectedModel('full'); localStorage.setItem(MODEL_CHOICE_KEY,'full') }}>{selectedModel === 'full' ? 'Dipilih' : 'Pilih Original'}</button></div>
        </article>
      </div>
      <div style={row}><span style={modelMeta}>Model aktif: {selectedModel === 'lite' ? 'Qwen Lite Q4F16' : 'Qwen Original Q4'}</span><button className="secondary-engine" disabled={busy} onClick={() => run('load-llm')}><Download size={14}/>{llmReady ? 'Muat ulang' : 'Unduh & muat'}</button></div>

      <article style={modelCard}>
        <div style={modelTop}><Mic size={22}/><div style={{flex:1}}><b>Whisper Tiny · Multilingual</b><small style={small}>Speech recognition · transkripsi termasuk Bahasa Indonesia</small></div>{asrReady && <CheckCircle2 color="#a8ef68"/>}</div>
        <p style={modelMeta}>Repo: {ASR_ID}</p>
        <p style={modelMeta}>Perkiraan sekitar 100 MB untuk bobot Q4 inti; ukuran cache aktual dapat berbeda. <a href="https://huggingface.co/onnx-community/whisper-tiny/tree/main/onnx" target="_blank" rel="noreferrer" style={link}>Detail file</a></p>
        <div style={row}><span style={modelMeta}>Status: {asrReady ? 'pernah berhasil dimuat' : 'belum dimuat'}</span><button className="secondary-engine" disabled={busy} onClick={() => run('load-asr')}><Download size={14}/>{asrReady ? 'Muat ulang' : 'Unduh model'}</button></div>
      </article>

      <div style={{...sectionLabel,marginTop:20}}>MODUL VISUAL</div>
      <div style={plannedCard}><ScanFace size={19}/><span><b>Face Detection</b><small style={small}>Deteksi wajah untuk crop pembicara. Belum diintegrasikan.</small></span><span style={tagMuted}>TAHAP BERIKUTNYA</span></div>

      {busy && <div style={progressBox}><div style={modelMeta}>{status}</div><div style={modelMeta}>{progress || 'Memproses…'}</div><div style={bar}><div style={{...barFill,width:progress.endsWith('%')?progress:'12%'}}/></div></div>}
      {!busy && <p style={modelMeta}>{status}{detail ? ' · '+detail : ''}</p>}
      <div style={row}>
        <span style={modelMeta}>WebGPU: {gpu === 'checking' ? 'memeriksa…' : gpu === 'available' ? 'API terdeteksi' : 'tidak terdeteksi'}</span>
        <button className="secondary-engine" disabled={busy || !llmReady} onClick={() => run('test-llm')}><Zap size={14}/>Test Qwen</button>
      </div>
      {testResult && <div style={resultBox}><b>Hasil uji lokal</b><p>{testResult}</p></div>}

      <div style={notice}><AlertCircle size={17}/><span>Unduhan pertama memerlukan internet. Qwen Lite memakai Q4F16 melalui WebGPU dan sengaja tidak fallback otomatis ke CPU agar browser tidak langsung mengunduh bobot besar kedua. Jika WebGPU tidak tersedia, pilih Qwen Original Q4. Cache dapat dihapus browser; status hanya mencatat keberhasilan pemuatan sebelumnya.</span></div>
      <footer style={footer}><span><HardDrive size={13}/> Penyimpanan cache browser</span><span>Whisper + Qwen harus dimuat untuk Local AI</span></footer>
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
const modelCard: React.CSSProperties = { padding:14,border:'1px solid #ffffff20',borderRadius:14,background:'#111722',marginBottom:10 }
const modelTop: React.CSSProperties = { display:'flex',alignItems:'center',gap:12 }
const modelMeta: React.CSSProperties = { color:'#8995aa',fontSize:10,lineHeight:1.55,margin:'6px 0 0',overflowWrap:'anywhere' }
const tagMuted: React.CSSProperties = { fontSize:8,letterSpacing:1,padding:'4px 6px',borderRadius:5,color:'#aab4c8',background:'#ffffff12',whiteSpace:'nowrap' }
const plannedCard: React.CSSProperties = { display:'flex',alignItems:'center',gap:12,padding:12,border:'1px solid #ffffff12',borderRadius:11,marginTop:8,color:'#aab4c8' }
const notice: React.CSSProperties = { display:'flex',gap:9,alignItems:'flex-start',padding:12,marginTop:18,borderRadius:10,background:'#f4c87912',color:'#e7c987',fontSize:11,lineHeight:1.55 }
const resultBox: React.CSSProperties = { marginTop:12,padding:12,borderRadius:10,background:'#a8ef6810',fontSize:12,lineHeight:1.5,overflowWrap:'anywhere' }
const footer: React.CSSProperties = { display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,marginTop:16,color:'#8995aa',fontSize:10 }
const row: React.CSSProperties = { display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,marginTop:10,flexWrap:'wrap' }
const link: React.CSSProperties = { color:'#a8ef68' }
const progressBox: React.CSSProperties = { margin:'14px 0',padding:12,background:'#ffffff0b',borderRadius:10 }
const bar: React.CSSProperties = { height:6,background:'#30394b',borderRadius:8,overflow:'hidden',marginTop:8 }
const barFill: React.CSSProperties = { height:'100%',background:'#a8ef68',transition:'width .2s' }
