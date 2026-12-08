import { pipeline } from '@huggingface/transformers'

const MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct'
let generator: any = null
let loading = false

self.onmessage = async (event: MessageEvent<{ type: 'install' | 'test' }>) => {
  const { type } = event.data
  try {
    if (!generator) {
      if (loading) return
      loading = true
      self.postMessage({ type: 'status', status: 'downloading', message: 'Memuat model Qwen 2.5 0.5B (quantized Q4)…' })
      try {
        generator = await pipeline('text-generation', MODEL_ID, {
          dtype: 'q4',
          device: 'webgpu',
          progress_callback: (progress: any) => {
            self.postMessage({ type: 'progress', progress })
          },
        })
      } catch (gpuError) {
        self.postMessage({ type: 'status', status: 'fallback', message: 'WebGPU tidak tersedia untuk model ini. Mencoba WebAssembly/CPU…' })
        generator = await pipeline('text-generation', MODEL_ID, {
          dtype: 'q4',
          progress_callback: (progress: any) => {
            self.postMessage({ type: 'progress', progress })
          },
        })
      } finally {
        loading = false
      }
      self.postMessage({ type: 'status', status: 'installed', message: 'Model berhasil dimuat. File model tersimpan pada cache browser Transformers.js.' })
    }

    if (type === 'test') {
      self.postMessage({ type: 'status', status: 'testing', message: 'Menjalankan uji inferensi lokal…' })
      const output = await generator(
        'Kamu adalah asisten analisis video. Balas dalam bahasa Indonesia: model lokal aktif.',
        { max_new_tokens: 48, temperature: 0.2 },
      )
      const generated = output?.[0]?.generated_text
      const answer = typeof generated === 'string'
        ? generated
        : Array.isArray(generated)
          ? String(generated[generated.length - 1]?.content ?? '')
          : JSON.stringify(generated ?? output)
      self.postMessage({ type: 'test-result', answer })
    } else {
      self.postMessage({ type: 'status', status: 'installed', message: 'Model siap digunakan di sesi browser ini.' })
    }
  } catch (error) {
    loading = false
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
