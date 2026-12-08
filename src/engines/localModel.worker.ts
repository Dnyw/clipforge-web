import { pipeline } from '@huggingface/transformers'

const LLM_ID = 'onnx-community/Qwen2.5-0.5B-Instruct'
const ASR_ID = 'onnx-community/whisper-tiny'
let generator: any = null
let transcriber: any = null
let llmDevice: 'webgpu' | 'wasm' = 'wasm'
let asrDevice: 'webgpu' | 'wasm' = 'wasm'

type ModelVariant = 'lite' | 'full'

type Request = {
  id: number
  type: 'load-llm' | 'load-asr' | 'test-llm' | 'transcribe' | 'recommend'
  variant?: ModelVariant
  audio?: ArrayBuffer
  offset?: number
  duration?: number
  transcript?: { start: number; end: number; text: string }[]
}

function send(id: number, type: string, payload: Record<string, unknown> = {}) {
  self.postMessage({ id, type, ...payload })
}

async function loadLLM(id: number, variant: ModelVariant = 'lite') {
  if (generator) return
  if (variant === 'lite') {
    send(id, 'status', { message: 'Mengunduh & memuat Qwen Lite Q4F16 (±483 MB) melalui WebGPU…' })
    if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
      throw new Error('Qwen Lite membutuhkan WebGPU. Browser ini tidak mendeteksi WebGPU; pilih Qwen Original Q4 sebagai alternatif.')
    }
    try {
      generator = await pipeline('text-generation', LLM_ID, {
        dtype: 'q4f16',
        device: 'webgpu',
        progress_callback: (progress: unknown) => send(id, 'progress', { progress }),
      })
      llmDevice = 'webgpu'
    } catch (error) {
      generator = null
      throw new Error('Qwen Lite gagal dimuat melalui WebGPU. Tidak dilakukan fallback otomatis agar browser tidak mengunduh model besar dan kehabisan memori. Detail: ' + (error instanceof Error ? error.message : String(error)))
    }
    return
  }
  send(id, 'status', { message: 'Mengunduh & memuat Qwen Original Q4 (±786 MB)…' })
  try {
    generator = await pipeline('text-generation', LLM_ID, {
      dtype: 'q4',
      device: 'webgpu',
      progress_callback: (progress: unknown) => send(id, 'progress', { progress }),
    })
    llmDevice = 'webgpu'
  } catch {
    send(id, 'status', { message: 'Qwen Original beralih ke WASM/CPU…' })
    generator = await pipeline('text-generation', LLM_ID, {
      dtype: 'q4',
      progress_callback: (progress: unknown) => send(id, 'progress', { progress }),
    })
    llmDevice = 'wasm'
  }
}

async function loadASR(id: number) {
  if (transcriber) return
  send(id, 'status', { message: 'Memuat Whisper Tiny multilingual…' })
  try {
    transcriber = await pipeline('automatic-speech-recognition', ASR_ID, {
      dtype: 'q4',
      device: 'webgpu',
      progress_callback: (progress: unknown) => send(id, 'progress', { progress }),
    })
    asrDevice = 'webgpu'
  } catch {
    send(id, 'status', { message: 'Whisper memakai WASM/CPU…' })
    transcriber = await pipeline('automatic-speech-recognition', ASR_ID, {
      dtype: 'q4',
      progress_callback: (progress: unknown) => send(id, 'progress', { progress }),
    })
    asrDevice = 'wasm'
  }
}

function wavToFloat32(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer)
  let offset = 12
  let dataOffset = -1
  let dataSize = 0
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
    const size = view.getUint32(offset + 4, true)
    if (id === 'data') {
      dataOffset = offset + 8
      dataSize = Math.min(size, view.byteLength - dataOffset)
      break
    }
    offset += 8 + size + (size % 2)
  }
  if (dataOffset < 0 || dataSize < 2) throw new Error('Data WAV tidak ditemukan.')
  const samples = new Float32Array(Math.floor(dataSize / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(dataOffset + i * 2, true) / 32768
  return samples
}

function extractGeneratedText(output: any): string {
  const generated = output?.[0]?.generated_text
  if (typeof generated === 'string') return generated
  if (Array.isArray(generated)) return String(generated[generated.length - 1]?.content ?? '')
  return String(generated ?? '')
}

function parseClips(text: string, duration: number) {
  const marker = text.lastIndexOf('\"clips\"')
  const start = marker >= 0 ? text.lastIndexOf('{', marker) : text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('Model tidak menghasilkan JSON rekomendasi yang valid. Coba ulangi analisis.')
  const parsed = JSON.parse(text.slice(start, end + 1))
  const raw = Array.isArray(parsed.clips) ? parsed.clips : []
  const clips = raw.map((clip: any) => ({
    start: Math.max(0, Math.min(duration - 1, Number(clip.start))),
    end: Math.max(0, Math.min(duration, Number(clip.end))),
    title: String(clip.title || 'Momen menarik'),
    reason: String(clip.reason || ''),
    hook: String(clip.hook || ''),
    score: Math.max(0, Math.min(100, Number(clip.score) || 0)),
    category: String(clip.category || 'Highlight'),
  })).filter((clip: any) => Number.isFinite(clip.start) && Number.isFinite(clip.end) && clip.end > clip.start + 5)
  if (!clips.length) throw new Error('Belum ada rekomendasi klip valid dari transkrip. Coba video dengan percakapan lebih jelas.')
  return clips.slice(0, 8)
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data
  const id = request.id
  try {
    if (request.type === 'load-llm' || request.type === 'test-llm' || request.type === 'recommend') {
      await loadLLM(id, request.variant || 'lite')
    }
    if (request.type === 'load-asr' || request.type === 'transcribe') {
      await loadASR(id)
    }

    if (request.type === 'load-llm' || request.type === 'load-asr') {
      send(id, 'done', { message: request.type === 'load-asr' ? 'Whisper berhasil dimuat dan masuk cache browser.' : 'Qwen berhasil dimuat dan masuk cache browser.', device: request.type === 'load-asr' ? asrDevice : llmDevice })
      return
    }

    if (request.type === 'test-llm') {
      const output = await generator('Balas singkat dalam bahasa Indonesia: Model AI lokal ClipForge aktif.', {
        max_new_tokens: 48, temperature: 0.2,
      })
      send(id, 'test-result', { answer: extractGeneratedText(output), device: llmDevice })
      return
    }

    if (request.type === 'transcribe') {
      if (!request.audio) throw new Error('Audio untuk transkripsi tidak tersedia.')
      const samples = wavToFloat32(request.audio)
      const result = await transcriber(samples, {
        sampling_rate: 16000,
        language: 'indonesian',
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: true,
      })
      const chunks = Array.isArray(result.chunks) ? result.chunks : []
      const transcript = chunks.length
        ? chunks.map((chunk: any) => {
            const localStart = typeof chunk.timestamp?.[0] === 'number' ? chunk.timestamp[0] : 0
            const localEnd = typeof chunk.timestamp?.[1] === 'number' ? chunk.timestamp[1] : (request.duration || 0)
            return {
              start: localStart + (request.offset || 0),
              end: localEnd + (request.offset || 0),
              text: String(chunk.text || '').trim(),
            }
          }).filter((chunk: any) => chunk.text)
        : [{ start: request.offset || 0, end: (request.offset || 0) + (request.duration || 0), text: String(result.text || '').trim() }]
      send(id, 'transcript', { transcript })
      return
    }

    if (request.type === 'recommend') {
      const transcript = request.transcript || []
      if (!transcript.length) throw new Error('Transkrip kosong. Tidak ada bahan untuk dianalisis.')
      const compact = transcript.map(item => '[' + item.start.toFixed(1) + '-' + item.end.toFixed(1) + 's] ' + item.text).join('\n')
      const prompt = [
        'Kamu adalah editor video Shorts berbahasa Indonesia.',
        'Pilih maksimal 8 momen paling menarik dari transkrip berikut.',
        'Utamakan cerita yang punya hook, kejutan, opini kuat, humor, fakta mengejutkan, atau penjelasan yang utuh.',
        'Jangan mengarang ucapan atau kejadian. Gunakan rentang waktu berdasarkan timestamp transkrip.',
        'Setiap klip idealnya 20 sampai 60 detik. Jika isi yang tersedia lebih pendek, jangan memaksakan durasi.',
        'Balas HANYA JSON valid tanpa markdown dengan bentuk:',
        '{"clips":[{"start":12.0,"end":48.0,"title":"judul singkat","reason":"alasan","hook":"kalimat pembuka","score":85,"category":"Story"}]}',
        'Durasi video: ' + request.duration + ' detik.',
        'TRANSKRIP:',
        compact,
      ].join('\n\n')
      const output = await generator(prompt, {
        max_new_tokens: 700,
        temperature: 0.25,
        do_sample: false,
      })
      const text = extractGeneratedText(output)
      send(id, 'recommendations', { clips: parseClips(text, Number(request.duration) || 0), raw: text, device: llmDevice })
    }
  } catch (error) {
    send(id, 'error', { message: error instanceof Error ? error.message : String(error) })
  }
}
