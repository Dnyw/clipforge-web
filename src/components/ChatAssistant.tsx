import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bot, Cpu, Send, Square, Trash2, Wifi, WifiOff, Zap } from 'lucide-react'

type ChatMessage = { id: string; role: 'user' | 'assistant'; content: string; tokensPerSecond?: number; durationMs?: number }
type BridgeStatus = { ok?: boolean; service?: string; loadState?: string; modelsReady?: boolean; activeBackend?: string; computeBackend?: string; model?: string; lastPerf?: { generationTokensPerSecond?: number } | null }

const API = 'http://127.0.0.1:8765'
const STORAGE_KEY = 'clipforge-local-chat-v1'

export default function ChatAssistant({ onClose }: { onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      return saved ? JSON.parse(saved) as ChatMessage[] : []
    } catch { return [] }
  })
  const [input, setInput] = useState('')
  const [status, setStatus] = useState<BridgeStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [backend, setBackend] = useState<'vulkan' | 'cpu'>('vulkan')
  const [waitingText, setWaitingText] = useState('Menyiapkan jawaban…')
  const endRef = useRef<HTMLDivElement>(null)
  const activeRequest = useRef(false)

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-40)))
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, busy])

  const refreshStatus = useCallback(async () => {
    setChecking(true)
    try {
      // /health only confirms the bridge process. Model readiness and the
      // active Vulkan/CPU backend are reported by /infer/status.
      const response = await fetch(API + '/infer/status', { cache: 'no-store' })
      const data = await response.json() as BridgeStatus
      if (!response.ok || !data.loadState) throw new Error('Bridge tidak merespons dengan benar.')
      setStatus(data)
      if (data.computeBackend === 'cpu') setBackend('cpu')
      else setBackend('vulkan')
      setError('')
    } catch {
      setStatus(null)
      setError('Bridge tidak terhubung. Buka ClipForge AI Bridge di HP yang sama dan pastikan layanannya berjalan.')
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => { void refreshStatus() }, [refreshStatus])

  async function sendMessage() {
    const text = input.trim()
    if (!text || busy) return
    if (!status?.modelsReady) {
      setError('Model belum siap. Muat model GGUF di aplikasi ClipForge AI Bridge terlebih dahulu.')
      return
    }
    setError('')
    const nextMessages: ChatMessage[] = [...messages, { id: crypto.randomUUID(), role: 'user', content: text }]
    setMessages(nextMessages)
    setInput('')
    setBusy(true)
    setWaitingText('Mengirim prompt ke Qwen lokal…')
    activeRequest.current = true
    try {
      const messages = [
        {
          role: 'system',
          content: 'Kamu adalah asisten AI lokal yang menjawab dalam Bahasa Indonesia. Jawab langsung, jelas, dan akurat. Ikuti seluruh instruksi pengguna. Jangan mengulang judul atau kerangka tanpa mengisi isinya. Jika diminta membuat ide editing, berikan detail konkret seperti timestamp, visual, narasi, dan teks layar. Jika tidak tahu, katakan tidak tahu.'
        },
        ...nextMessages.slice(-8).map(message => ({ role: message.role, content: message.content }))
      ]
      const startResponse = await fetch(API + '/infer/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      })
      const started = await startResponse.json() as { ok?: boolean; requestId?: string; error?: string }
      if (!startResponse.ok || !started.ok || !started.requestId) throw new Error(started.error || 'Bridge menolak permintaan inferensi.')
      let completed = false
      while (activeRequest.current && !completed) {
        await new Promise(resolve => window.setTimeout(resolve, 700))
        const response = await fetch(API + '/infer/status', { cache: 'no-store' })
        const current = await response.json() as {
          inferenceState?: string
          requestId?: string
          result?: { ok?: boolean; text?: string; error?: string; durationMs?: number; tokens?: number; perf?: { generationTokensPerSecond?: number } } | null
        }
        if (current.requestId !== started.requestId) throw new Error('ID permintaan berubah. Coba kirim pesan lagi.')
        if (current.inferenceState === 'failed') throw new Error(current.result?.error || 'Inferensi gagal.')
        if (current.inferenceState === 'completed' && current.result) {
          if (!current.result.ok) throw new Error(current.result.error || 'Model gagal menghasilkan jawaban.')
          const answer = current.result.text?.trim()
          if (!answer) throw new Error('Model mengembalikan jawaban kosong.')
          setMessages(previous => [...previous, {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: answer,
            tokensPerSecond: current.result?.perf?.generationTokensPerSecond,
            durationMs: current.result?.durationMs,
          }])
          completed = true
        } else {
          setWaitingText(current.inferenceState === 'queued' ? 'Menunggu antrean model…' : 'Qwen sedang berpikir…')
        }
      }
    } catch (caught) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      setError(detail)
    } finally {
      activeRequest.current = false
      setBusy(false)
      void refreshStatus()
    }
  }

  async function stopGeneration() {
    activeRequest.current = false
    try { await fetch(API + '/infer/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }) } catch { /* local cancellation still stops polling */ }
    setBusy(false)
    setWaitingText('Generasi dihentikan.')
  }

  async function changeBackend(next: 'vulkan' | 'cpu') {
    setBackend(next)
    setError('')
    try {
      const response = await fetch(API + '/models/backend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: next }),
      })
      const result = await response.json() as { ok?: boolean; error?: string; loadState?: string }
      if (!response.ok || !result.ok) throw new Error(result.error || 'Gagal mengubah backend.')
      if (result.loadState !== 'ready') {
        const load = await fetch(API + '/models/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        if (!load.ok) throw new Error('Backend tersimpan, tetapi pemuatan ulang model gagal.')
      }
      setError(next === 'vulkan' ? 'Backend Vulkan dipilih. Jika model perlu dimuat ulang, lakukan dari aplikasi Bridge.' : 'Backend CPU dipilih. Jika model perlu dimuat ulang, lakukan dari aplikasi Bridge.')
      await refreshStatus()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      await refreshStatus()
    }
  }

  function clearChat() {
    setMessages([])
    localStorage.removeItem(STORAGE_KEY)
    setError('')
  }

  return <div style={overlay}>
    <section style={panel}>
      <header style={header}>
        <button onClick={onClose} style={iconButton} aria-label="Kembali"><ArrowLeft size={19}/></button>
        <div style={{flex:1,minWidth:0}}>
          <div style={{display:'flex',alignItems:'center',gap:8,fontWeight:800}}><Bot size={21}/> ClipForge Local Chat</div>
          <div style={subline}>{status?.model || 'Qwen GGUF'} · {status?.activeBackend || 'Bridge belum terhubung'}</div>
        </div>
        <button onClick={clearChat} style={iconButton} aria-label="Hapus percakapan" title="Hapus percakapan"><Trash2 size={17}/></button>
      </header>

      <div style={toolbar}>
        <span style={{display:'flex',alignItems:'center',gap:6,color:status?.modelsReady?'#9fe870':'#f2bd70'}}>{checking ? <Wifi size={14}/> : status?.modelsReady ? <Wifi size={14}/> : <WifiOff size={14}/>} {checking ? 'Memeriksa Bridge…' : status?.modelsReady ? 'AI lokal siap' : 'Model belum siap'}</span>
        <label style={{display:'flex',alignItems:'center',gap:6}}> <Cpu size={14}/> <select value={backend} disabled={busy || !status} onChange={event => void changeBackend(event.target.value as 'vulkan'|'cpu')} style={selectStyle}><option value="vulkan">GPU Vulkan</option><option value="cpu">CPU</option></select></label>
        <button onClick={() => void refreshStatus()} style={refreshButton} disabled={checking}>Periksa</button>
      </div>

      <div style={messagesArea}>
        {messages.length === 0 && <div style={empty}>
          <div style={botCircle}><Bot size={30}/></div>
          <h2>Mulai percakapan</h2>
          <p>Pesan diproses oleh Qwen di HP ini melalui ClipForge AI Bridge. Tidak perlu Gemini.</p>
          <div style={suggestions}>
            {['Jelaskan cara kerja GPU smartphone.','Buat ringkasan tentang kecerdasan buatan.','Apa perbedaan CPU dan GPU?'].map(value => <button key={value} onClick={() => setInput(value)}>{value}</button>)}
          </div>
        </div>}
        {messages.map(message => <div key={message.id} style={{display:'flex',justifyContent:message.role==='user'?'flex-end':'flex-start'}}>
          <article style={bubble(message.role)}>
            <div style={messageLabel}>{message.role === 'user' ? 'Kamu' : 'Qwen · Lokal'}</div>
            <div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:1.6}}>{message.content}</div>
            {message.role === 'assistant' && <div style={meta}><Zap size={12}/> {typeof message.tokensPerSecond === 'number' ? message.tokensPerSecond.toFixed(2)+' token/detik' : 'Inferensi lokal'}{typeof message.durationMs === 'number' ? ' · '+(message.durationMs/1000).toFixed(1)+' dtk' : ''}</div>}
          </article>
        </div>)}
        {busy && <div style={{...bubble('assistant'),alignSelf:'flex-start',color:'#a8ef68'}}>{waitingText}</div>}
        <div ref={endRef}/>
      </div>

      {error && <div style={errorBox}>{error}</div>}
      <form onSubmit={event => { event.preventDefault(); void sendMessage() }} style={composer}>
        <textarea value={input} onChange={event => setInput(event.target.value)} placeholder="Tulis pesan untuk Qwen lokal…" rows={2} disabled={busy} style={textareaStyle}/>
        {busy ? <button type="button" onClick={() => void stopGeneration()} style={stopButton} aria-label="Hentikan"><Square size={17}/></button> : <button type="submit" disabled={!input.trim() || !status?.modelsReady} style={sendButton} aria-label="Kirim"><Send size={18}/></button>}
      </form>
      <div style={footnote}>Berjalan di perangkat · {status?.computeBackend === 'vulkan' ? 'Vulkan dipilih' : 'CPU dipilih'} · Model dan riwayat chat tersimpan terpisah</div>
    </section>
  </div>
}

const overlay: React.CSSProperties = { position:'fixed',inset:0,zIndex:1100,background:'#0d111b',display:'flex',justifyContent:'center',padding:'env(safe-area-inset-top) 0 env(safe-area-inset-bottom)' }
const panel: React.CSSProperties = { width:'min(820px,100%)',height:'100%',display:'flex',flexDirection:'column',background:'#111722',color:'#eef0f6',fontFamily:'inherit' }
const header: React.CSSProperties = { display:'flex',alignItems:'center',gap:12,padding:'14px 16px',borderBottom:'1px solid #ffffff18' }
const iconButton: React.CSSProperties = { border:0,background:'#ffffff12',color:'#eef0f6',borderRadius:10,padding:9,cursor:'pointer',display:'grid',placeItems:'center' }
const subline: React.CSSProperties = { color:'#8793a8',fontSize:10,marginTop:3,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap' }
const toolbar: React.CSSProperties = { display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,padding:'9px 14px',fontSize:11,borderBottom:'1px solid #ffffff12',flexWrap:'wrap' }
const selectStyle: React.CSSProperties = { background:'#202838',color:'#eef0f6',border:'1px solid #ffffff20',borderRadius:8,padding:'6px 8px',fontSize:11 }
const refreshButton: React.CSSProperties = { background:'transparent',border:'1px solid #ffffff22',color:'#b9c2d2',borderRadius:8,padding:'6px 9px',fontSize:10 }
const messagesArea: React.CSSProperties = { flex:1,overflowY:'auto',padding:'18px 14px',display:'flex',flexDirection:'column',gap:12 }
const empty: React.CSSProperties = { margin:'auto',maxWidth:420,textAlign:'center',padding:'20px 4px',color:'#eef0f6' }
const botCircle: React.CSSProperties = { width:58,height:58,borderRadius:20,background:'#a8ef6818',color:'#a8ef68',display:'grid',placeItems:'center',margin:'0 auto 14px' }
const suggestions: React.CSSProperties = { display:'grid',gap:8,marginTop:18 }
const bubble = (role:'user'|'assistant'): React.CSSProperties => ({ maxWidth:'88%',padding:'12px 14px',borderRadius:role==='user'?'17px 17px 5px 17px':'17px 17px 17px 5px',background:role==='user'?'#283447':'#1b2635',border:'1px solid #ffffff12',fontSize:13 })
const messageLabel: React.CSSProperties = { color:'#a8ef68',fontSize:10,fontWeight:800,marginBottom:6 }
const meta: React.CSSProperties = { display:'flex',alignItems:'center',gap:5,color:'#8491a6',fontSize:10,marginTop:9 }
const composer: React.CSSProperties = { display:'flex',alignItems:'flex-end',gap:9,padding:'12px 14px',borderTop:'1px solid #ffffff18',background:'#151d2a' }
const textareaStyle: React.CSSProperties = { flex:1,resize:'none',background:'#202838',color:'#eef0f6',border:'1px solid #ffffff1c',borderRadius:14,padding:'12px',font:'13px inherit',outline:'none' }
const sendButton: React.CSSProperties = { width:44,height:44,border:0,borderRadius:14,background:'#a8ef68',color:'#111722',display:'grid',placeItems:'center' }
const stopButton: React.CSSProperties = { ...sendButton,background:'#f2bd70' }
const errorBox: React.CSSProperties = { margin:'0 14px 8px',padding:10,borderRadius:9,background:'#f2bd7018',color:'#f2bd70',fontSize:11,lineHeight:1.5 }
const footnote: React.CSSProperties = { textAlign:'center',padding:'7px 10px 10px',color:'#68758a',fontSize:9 }
const suggestionsButton: React.CSSProperties = { border:'1px solid #ffffff20',background:'#1b2635',color:'#bfc9d9',padding:10,borderRadius:10,fontSize:11 }
