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

      if (new URL(request.url).pathname.endsWith('/speaker-track')) {
        const duration = Number(body.duration);
        const audio = body.audio;
        const frames = Array.isArray(body.frames) ? body.frames : [];
        if (!Number.isFinite(duration) || duration <= 0 || duration > 180 ||
            typeof audio !== 'string' || !frames.length || frames.length > 45) {
          return json({ error: "Data speaker tracking tidak valid." }, 400, origin);
        }
        const encodedSize = audio.length + frames.reduce((sum, frame) =>
          sum + (typeof frame.data === 'string' ? frame.data.length : 0), 0);
        if (encodedSize > 18 * 1024 * 1024) {
          return json({ error: "Data analisis terlalu besar. Gunakan klip yang lebih pendek." }, 413, origin);
        }
        const parts = [
          {
            text: [
              "Tugas: analisis speaker tracking untuk video vertikal.",
              "Audio WAV berikut adalah audio lengkap klip dengan durasi " + duration.toFixed(2) + " detik.",
              "Setiap gambar adalah frame dari klip yang sama, dengan timestamp relatif yang disertakan.",
              "Tentukan posisi horizontal orang yang paling mungkin sedang berbicara pada setiap frame.",
              "Gunakan bukti visual mulut/wajah dan konteks audio. Bandingkan frame berurutan untuk mengenali pergantian pembicara.",
              "centerX adalah titik tengah wajah/pembicara dalam koordinat horizontal ternormalisasi 0 sampai 1; 0 paling kiri, 1 paling kanan.",
              "Jika hanya satu orang terlihat, pilih orang tersebut. Jika tidak ada wajah atau pembicara tidak dapat dipastikan, gunakan centerX 0.5 dan confidence rendah.",
              "Jangan mengarang orang yang tidak terlihat. Hindari perpindahan ekstrem jika bukti tidak jelas.",
              "Kembalikan satu titik untuk SETIAP frame yang diberikan, urut sesuai timestamp. time harus sama persis dengan offsetSeconds frame.",
              "Balas JSON saja: { \"points\": [ { \"time\": number, \"centerX\": number, \"confidence\": number } ] }.",
              "confidence bernilai 0 sampai 1. Bahasa internal tidak perlu dijelaskan."
            ].join("\n")
          },
          { inline_data: { mime_type: "audio/wav", data: audio } }
        ];
        for (const frame of frames) {
          if (typeof frame.data !== 'string' || !Number.isFinite(Number(frame.offsetSeconds))) continue;
          parts.push({ text: "Frame pada detik " + Number(frame.offsetSeconds).toFixed(3) + ":" });
          parts.push({ inline_data: { mime_type: "image/jpeg", data: frame.data } });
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
              generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
            }),
          },
        );
        const result = await response.json();
        if (!response.ok) {
          return json({ error: result?.error?.message || "Gemini gagal menganalisis pembicara." }, response.status, origin);
        }
        const text = result?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("").trim();
        if (!text) return json({ error: "Gemini tidak mengembalikan data speaker tracking." }, 502, origin);
        let parsed;
        try { parsed = JSON.parse(text); }
        catch { return json({ error: "Format hasil speaker tracking tidak valid." }, 502, origin); }
        const points = (Array.isArray(parsed.points) ? parsed.points : [])
          .filter(point => Number.isFinite(Number(point.time)) &&
            Number.isFinite(Number(point.centerX)) &&
            Number(point.time) >= 0 && Number(point.time) <= duration)
          .map(point => ({
            time: Math.max(0, Math.min(duration, Number(point.time))),
            centerX: Math.max(0, Math.min(1, Number(point.centerX))),
            confidence: Math.max(0, Math.min(1, Number(point.confidence) || 0)),
          }))
          .sort((a, b) => a.time - b.time)
          .slice(0, 45);
        if (!points.length) return json({ error: "Tidak ada posisi pembicara yang berhasil dianalisis." }, 502, origin);
        return json({ points, model: "gemini-3.5-flash-lite" }, 200, origin);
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
