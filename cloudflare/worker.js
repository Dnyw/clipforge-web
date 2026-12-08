const ALLOWED_ORIGINS = new Set([
  "https://dnyw.github.io",
  "http://localhost:5173",
]);

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://dnyw.github.io",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors(origin), "Content-Type": "application/json; charset=utf-8" },
  });
}

async function fetchGeminiWithRetry(url, options) {
  const retryable = new Set([429, 500, 502, 503, 504]);
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    response = await fetch(url, options);
    if (response.ok || !retryable.has(response.status) || attempt === 2) return response;
    const retryAfter = Number(response.headers.get("Retry-After"));
    const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 8000)
      : 1200 * (attempt + 1);
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return response;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors(origin) });
    }
    if (request.method !== "POST") {
      return json({ error: "Gunakan metode POST." }, 405, origin);
    }
    if (!ALLOWED_ORIGINS.has(origin)) {
      return json({ error: "Origin tidak diizinkan." }, 403, origin);
    }
    if (!env.GEMINI_API_KEY) {
      return json({ error: "Secret GEMINI_API_KEY belum dipasang." }, 500, origin);
    }

    try {
      const body = await request.json();
      if (body.mode === "transcribe") {
        const audioData = body.data;
        const startSeconds = Number(body.startSeconds);
        const durationSeconds = Number(body.durationSeconds);
        if (typeof audioData !== "string" || audioData.length > 8 * 1024 * 1024 ||
            !Number.isFinite(startSeconds) || !Number.isFinite(durationSeconds) ||
            startSeconds < 0 || durationSeconds <= 0 || durationSeconds > 60.5) {
          return json({ error: "Data audio transkripsi tidak valid." }, 400, origin);
        }
        const transcriptionPrompt = [
          "Transkripsikan audio ini menjadi subtitle dalam bahasa yang benar-benar terdengar. Jangan menerjemahkan kecuali dialog memang memakai bahasa tersebut.",
          "Pisahkan kalimat menjadi potongan subtitle pendek yang nyaman dibaca, idealnya 2-8 kata per baris.",
          "Berikan timestamp relatif terhadap awal audio, dalam detik desimal. Jangan membuat dialog yang tidak terdengar.",
          "Jika ada bagian tidak jelas, jangan menebak. Abaikan suara non-verbal yang tidak membentuk kata.",
          "Balas JSON saja: { \"lines\": [ { \"start\": number, \"end\": number, \"text\": string } ] }.",
          "Durasi audio: " + durationSeconds + " detik. Bahasa subtitle: ikuti bahasa audio."
        ].join("\\n");
        const transcriptionResponse = await fetchGeminiWithRetry(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [
                { text: transcriptionPrompt },
                { inline_data: { mime_type: "audio/wav", data: audioData } }
              ] }],
              generationConfig: { temperature: 0.1, responseMimeType: "application/json" }
            })
          }
        );
        const transcriptionResult = await transcriptionResponse.json();
        if (!transcriptionResponse.ok) {
          return json({ error: transcriptionResult?.error?.message || "Gemini gagal mentranskripsikan audio." }, transcriptionResponse.status, origin);
        }
        const transcriptionText = transcriptionResult?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
        if (!transcriptionText) return json({ error: "Gemini tidak mengembalikan transkripsi." }, 502, origin);
        let transcription;
        try { transcription = JSON.parse(transcriptionText); }
        catch { return json({ error: "Format transkripsi Gemini tidak valid." }, 502, origin); }
        const lines = (Array.isArray(transcription.lines) ? transcription.lines : [])
          .filter(line => Number.isFinite(Number(line.start)) && Number.isFinite(Number(line.end)) &&
            Number(line.start) >= 0 && Number(line.end) > Number(line.start) &&
            Number(line.start) <= durationSeconds)
          .map(line => ({
            start: Math.max(0, Math.min(durationSeconds, Number(line.start))),
            end: Math.max(0, Math.min(durationSeconds, Number(line.end))),
            text: String(line.text || "").trim().slice(0, 500)
          }))
          .filter(line => line.text && line.end > line.start)
          .slice(0, 120);
        return json({ lines, model: "gemini-3.5-flash-lite" }, 200, origin);
      }
      const duration = Number(body.duration);
      const segments = body.audioSegments;
      if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(segments) || !segments.length) {
        return json({ error: "Data audio atau durasi video tidak valid." }, 400, origin);
      }
      if (segments.length > 36) {
        return json({ error: "Maksimal 36 sampel audio per analisis." }, 400, origin);
      }
      const encodedSize = segments.reduce((sum, item) => {
        const audioSize = typeof item.data === "string" ? item.data.length : 0;
        const frameSize = Array.isArray(item.frames)
          ? item.frames.reduce((total, frame) => total + (typeof frame.data === "string" ? frame.data.length : 0), 0)
          : 0;
        return sum + audioSize + frameSize;
      }, 0);
      if (encodedSize > 18 * 1024 * 1024) {
        return json({ error: "Sampel audio terlalu besar. Kurangi jumlah atau durasi sampel." }, 413, origin);
      }

      const parts = [{
        text: [
          "Kamu adalah editor YouTube Shorts yang ahli menemukan momen lucu. Analisis audio DAN frame gambar dari sampel video.",
          "Cari punchline, setup-payoff, reaksi lucu, tawa, dialog kocak, kejadian absurd, ekspresi, dan aksi visual yang benar-benar terlihat.",
          "Gunakan audio untuk memahami dialog dan timing; gunakan gambar untuk memahami ekspresi, gerakan, dan konteks visual. Jangan mengarang hal yang tidak terlihat atau terdengar.",
          "Prioritaskan momen yang memang lucu, bukan sekadar orang tertawa. Pertahankan setup, momen lucu, dan reaksi setelahnya.",
          "Jangan terlalu ketat: jika tidak menemukan momen yang sangat lucu, pilih momen paling berpotensi menarik atau menghibur berdasarkan bukti audio/visual yang tersedia, beri skor lebih rendah, dan jelaskan ketidakpastiannya.",
          "Berikan maksimal 8 rekomendasi terbaik. Gunakan timestamp asli video, bukan waktu relatif sampel.",
          "Jika video minimal 60 detik, setiap rekomendasi wajib 60 sampai 90 detik. Bila momen lucu yang terdeteksi hanya 5-20 detik, perluas rentang di sekitarnya agar setup dan reaksi ikut masuk. Letakkan momen lucu sedekat mungkin dengan tengah rentang. Jika video lebih pendek, gunakan durasi yang tersedia. Jangan membuat timestamp di luar durasi video.",
          "Sampel hanya mewakili sebagian kecil video. Jangan mengklaim mengetahui dialog atau kejadian di antara sampel. Jika bukti belum cukup, jelaskan ketidakpastian dan pilih kandidat paling masuk akal dengan skor rendah. Kembalikan clips kosong hanya jika sampel tidak menyediakan materi yang dapat dinilai.",
          "Beri score 0-100 dan category seperti Punchline, Reaksi, Dialog, atau Absurd.",
          "Balas JSON saja dengan format: { \"clips\": [ { \"start\": number, \"end\": number, \"title\": string, \"reason\": string, \"hook\": string, \"score\": number, \"category\": string } ] }.",
          "Nilai start dan end harus dalam detik, start lebih kecil dari end, dan end tidak boleh melebihi " + duration + ".",
          "Durasi video: " + duration + " detik. Bahasa jawaban: Indonesia.",
        ].join("\n"),
      }];

      for (const segment of segments) {
        if (typeof segment.data !== "string" || !Number.isFinite(Number(segment.startSeconds))) continue;
        parts.push({ text: "Sampel audio berikut dimulai pada detik " + Number(segment.startSeconds).toFixed(2) + " dan berdurasi " + Number(segment.durationSeconds || 12).toFixed(2) + " detik. Gunakan timestamp ini untuk menempatkan isi audio pada timeline video." });
        parts.push({
          inline_data: {
            mime_type: "audio/wav",
            data: segment.data,
          },
        });
        if (Array.isArray(segment.frames)) {
          for (const frame of segment.frames.slice(0, 3)) {
            if (typeof frame.data !== "string") continue;
            parts.push({ text: "Frame visual pada sekitar detik " + (Number(segment.startSeconds) + Number(frame.offsetSeconds || 0)).toFixed(2) + " dari video asli:" });
            parts.push({ inline_data: { mime_type: "image/jpeg", data: frame.data } });
          }
        }
      }

      const response = await fetchGeminiWithRetry(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": env.GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: {
              temperature: 0.25,
              responseMimeType: "application/json",
            },
          }),
        },
      );

      const result = await response.json();
      if (!response.ok) {
        const detail = result?.error?.message || "Gemini API gagal memproses audio.";
        return json({ error: detail }, response.status, origin);
      }

      const text = result?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || "")
        .join("")
        .trim();
      if (!text) return json({ error: "Gemini tidak mengembalikan hasil analisis." }, 502, origin);

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return json({ error: "Format jawaban Gemini tidak valid.", raw: text.slice(0, 1000) }, 502, origin);
      }

      const clips = (Array.isArray(parsed.clips) ? parsed.clips : [])
        .filter((clip) => Number.isFinite(Number(clip.start)) &&
          Number.isFinite(Number(clip.end)) &&
          Number(clip.start) >= 0 &&
          Number(clip.end) > Number(clip.start) &&
          Number(clip.start) < duration)
        .map((clip) => {
          const minLength = Math.min(60, duration);
          const maxLength = Math.min(90, duration);
          let start = Math.max(0, Math.min(duration, Number(clip.start)));
          let end = Math.max(0, Math.min(duration, Number(clip.end)));
          if (end <= start) return null;
          const targetLength = Math.min(maxLength, Math.max(minLength, end - start));
          const midpoint = (start + end) / 2;
          start = Math.max(0, Math.min(duration - targetLength, midpoint - targetLength / 2));
          end = start + targetLength;
          return {
            start,
            end,
            title: String(clip.title || "Momen menarik").slice(0, 100),
            reason: String(clip.reason || "").slice(0, 240),
            hook: String(clip.hook || "").slice(0, 160),
            score: Math.max(0, Math.min(100, Number(clip.score) || 0)),
            category: String(clip.category || "Momen lucu").slice(0, 40),
          };
        })
        .filter(Boolean)
        .slice(0, 8);

      return json({ clips, model: "gemini-3.5-flash-lite" }, 200, origin);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Kesalahan Worker." }, 500, origin);
    }
  },
};
