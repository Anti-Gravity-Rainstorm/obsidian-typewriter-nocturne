/* 打字机声音：从 Typewriter Nocturne 移植
   ==================================================================
   来源：Chaosnap/Typewriter-Nocturne（MIT）
     lib/nocturne/typewriter/sound-engine.ts

   那是「离线渲染成 AudioBuffer、按键时只启动一个 source」的做法（为了不拖慢按键）。
   这里直接实时合成：一次击键约 4 个节点，开销可以忽略，换来代码短得多。
   音色参数（body / click / ring 等）与合成结构照抄。
*/

const VOICES = {
  standard: { body: 140, bodyGain: 0.9, click: 2600, clickGain: 0.75, ring: 3300, ringGain: 0.16, level: 1 },
  portable: { body: 190, bodyGain: 0.5, click: 3600, clickGain: 0.9, ring: 4300, ringGain: 0.22, level: 0.9 },
  electric: { body: 105, bodyGain: 0.75, click: 1700, clickGain: 0.4, ring: 2500, ringGain: 0.06, level: 0.85 },
  whisper: { body: 160, bodyGain: 0.3, click: 3000, clickGain: 0.3, ring: 3700, ringGain: 0.04, level: 0.6 },
};

/* ---------- 合成积木（照 sound-engine.ts） ----------
   注意 at 是**相对**本次播放的偏移；绝对时间要加 T0。
   原实现在 OfflineAudioContext 里从 0 开始跑，at 可以直接用；
   实时上下文里 currentTime 一直在走，不加 T0 就会把声音排到过去（第一下响、后面全哑）。 */

let T0 = 0;


function envelope(ctx, out, { at, peak, decay, attack = 0.0006 }) {
  const t = T0 + at;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(Math.max(peak, 0.0001), t + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  gain.connect(out);
  return gain;
}

function noiseBuffer(ctx, seconds) {
  const len = Math.max(1, Math.ceil(seconds * ctx.sampleRate));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

/** 一段过滤噪声：字头打在色带上就是这种"哒" */
function burst(ctx, out, { type, frequency, q = 0.7 }, shape) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx, shape.decay + 0.02);
  const biquad = ctx.createBiquadFilter();
  biquad.type = type;
  biquad.frequency.value = frequency;
  biquad.Q.value = q;
  const gain = envelope(ctx, out, shape);
  src.connect(biquad).connect(gain);
  src.start(T0 + shape.at);
}

/** 压纸滚筒的闷响：阻尼正弦，带一点向下滑音 */
function thump(ctx, out, frequency, shape) {
  const t = T0 + shape.at;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(frequency * 1.6, t);
  osc.frequency.exponentialRampToValueAtTime(frequency, t + 0.02);
  const gain = envelope(ctx, out, shape);
  osc.connect(gain);
  osc.start(t);
  osc.stop(t + shape.decay + 0.05);
}

/** 一次击键：字头 + 滚筒 + 字杆余振 + 字杆落回 */
function strike(ctx, out, voice, weight = 1) {
  const jitter = () => 0.92 + Math.random() * 0.16;
  burst(ctx, out, { type: "highpass", frequency: voice.click * jitter() },
    { at: 0, peak: voice.clickGain, decay: 0.012 });
  thump(ctx, out, voice.body * jitter() * (2 - weight),
    { at: 0, peak: voice.bodyGain * weight, decay: 0.05 });
  burst(ctx, out, { type: "bandpass", frequency: voice.ring * jitter(), q: 16 },
    { at: 0.002, peak: voice.ringGain, decay: 0.1 });
  burst(ctx, out, { type: "bandpass", frequency: voice.click * 0.7 * jitter(), q: 2 },
    { at: 0.024 + Math.random() * 0.008, peak: voice.clickGain * 0.28, decay: 0.01 });
}

/** 回车：走一架齿 + 字车滑回 + 边档 */
function carriageReturn(ctx, out, voice) {
  for (let i = 0; i < 5; i++) {
    burst(ctx, out, { type: "bandpass", frequency: 2200 + Math.random() * 400, q: 3 },
      { at: i * 0.026, peak: 0.45 - i * 0.06, decay: 0.008 });
  }
  const slide = ctx.createBufferSource();
  slide.buffer = noiseBuffer(ctx, 0.4);
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.Q.value = 1.4;
  filter.frequency.setValueAtTime(1900, T0 + 0.12);
  filter.frequency.exponentialRampToValueAtTime(520, T0 + 0.44);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, T0 + 0.12);
  gain.gain.linearRampToValueAtTime(0.32, T0 + 0.18);
  gain.gain.exponentialRampToValueAtTime(0.0001, T0 + 0.46);
  slide.connect(filter).connect(gain).connect(out);
  slide.start(T0 + 0.12);
  thump(ctx, out, voice.body * 0.7, { at: 0.46, peak: voice.bodyGain * 1.1, decay: 0.08 });
  burst(ctx, out, { type: "highpass", frequency: 1500 }, { at: 0.46, peak: 0.5, decay: 0.02 });
}

/** 左右移动：擒纵机构放过一齿 */
function escapement(ctx, out, voice) {
  burst(ctx, out, { type: "bandpass", frequency: 3400 * (0.95 + Math.random() * 0.1), q: 5 },
    { at: 0, peak: 0.3, decay: 0.006 });
  burst(ctx, out, { type: "highpass", frequency: voice.click },
    { at: 0.002, peak: voice.clickGain * 0.12, decay: 0.004 });
}

/** 上下翻历史：滚筒转过一格 */
function platenNotch(ctx, out, voice) {
  for (let i = 0; i < 2; i++) {
    burst(ctx, out, { type: "bandpass", frequency: 2500 + Math.random() * 500, q: 4 },
      { at: i * 0.032, peak: 0.36, decay: 0.009 });
  }
  burst(ctx, out, { type: "lowpass", frequency: 520 },
    { at: 0, peak: 0.14, decay: 0.12, attack: 0.01 });
  thump(ctx, out, voice.body * 1.4, { at: 0.004, peak: voice.bodyGain * 0.22, decay: 0.03 });
}

/** 行尾小铃 */
function bell(ctx, out) {
  const partials = [[2093, 0.5, 1.3], [5230, 0.12, 0.6], [3150, 0.09, 0.9]];
  for (const [frequency, peak, decay] of partials) {
    const osc = ctx.createOscillator();
    osc.frequency.value = frequency;
    const gain = envelope(ctx, out, { at: 0, peak, decay, attack: 0.002 });
    osc.connect(gain);
    osc.start(T0);
    osc.stop(T0 + decay + 0.1);
  }
}

/* ---------- 房间混响（照 sound-engine.ts::roomResponse） ---------- */

/** 稳定的伪随机（照 sound-engine.ts::random）。
 *  【为什么不用 Math.random】房间 IR 必须是**固定**的 ——
 *  每次重新生成一个不同的 IR，同一台打字机听起来会像换了个房间。 */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 一间短促、温暖的房间：衰减的立体声噪声，做卷积混响的脉冲响应。
 * 逐字照抄 sound-engine.ts::roomResponse（0.38s、三次方衰减、seed 1729）。
 * 这就是原作注释说的「desk and the walls answer each strike」——
 * 没有它，每一下敲击都落在真空里，听起来"有但不对"。
 */
function roomResponse(ctx) {
  const length = Math.ceil(0.38 * ctx.sampleRate);
  const response = ctx.createBuffer(2, length, ctx.sampleRate);
  const rand = seededRandom(1729);
  for (let channel = 0; channel < 2; channel++) {
    const data = response.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      data[i] = (rand() * 2 - 1) * Math.pow(1 - i / length, 3.2);
    }
  }
  return response;
}

/* ---------- 引擎 ---------- */

function createEngine() {
  let ctx = null;
  let master = null;

  const ensure = () => {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 1;
      master.connect(ctx.destination);

      /* 【房间混响：原作 ensureContext() 的做法】
         一把干声接到 destination，另一路经 convolver + wet 送回 ——
         所以每个声音同时有"近处的直接声"和"房间的回答"。
         wet=0.16 是原作值（很低，只是让房间存在，不是大厅）。 */
      try {
        const room = ctx.createConvolver();
        room.buffer = roomResponse(ctx);
        const wet = ctx.createGain();
        wet.gain.value = 0.16;
        master.connect(room).connect(wet).connect(ctx.destination);
      } catch (e) {
        /* 老浏览器没有 ConvolverNode 时静默降级为干声 —— 声音还在，只是没有房间 */
      }
    }
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  };

  return {
    /** kind: key | space | backspace | return | arrow | history | bell */
    play(kind, opts = {}) {
      const audio = ensure();
      if (!audio) return false;

      // 首次按键时上下文可能是 suspended：直接排程会"排在过去"，听不到。
      // 先 resume，等它真的 running 再排一次。
      if (audio.state !== "running") {
        if (this._pending) return true;
        this._pending = true;
        audio.resume?.().then(() => {
          this._pending = false;
          this.play(kind, opts);
        });
        return true;
      }

      const voice = VOICES[opts.voice] || VOICES.standard;
      const out = audio.createGain();
      /* 声部增益 × 音量。原作的 LOUDNESS[kind] 表我们没搬（只用了 voice.level），
         这里保持既有行为，只把 level 乘进去。 */
      out.gain.value = (opts.volume ?? 0.6) * voice.level;

      /* 【立体声定位：声音从"字头站的地方"发出】
         原作 PlayOptions.pan ∈ [−1,1]，stage-controller 按字头在纸上的
         横向位置算出来传进去（字头在左 → 声音偏左）。
         没有这一条，打字机听起来是"贴在你耳朵上"而不是"在桌面上"。
         pan 由调用方给（main.src.js 传当前字头位置），没给就居中。 */
      const panner = audio.createStereoPanner ? audio.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = Math.max(-1, Math.min(1, Number(opts.pan) || 0));
        out.connect(panner).connect(master);
      } else {
        /* 老浏览器没有 StereoPannerNode：直接接 master，声音还是对的，只是没有左右 */
        out.connect(master);
      }

      T0 = audio.currentTime + 0.004; // 本次播放的时间原点
      switch (kind) {
        case "return":
          carriageReturn(audio, out, voice);
          break;
        case "arrow":
          escapement(audio, out, voice);
          break;
        case "history":
          platenNotch(audio, out, voice);
          break;
        case "bell":
          bell(audio, out);
          break;
        case "space":
          strike(audio, out, voice, 1.15);
          break;
        case "backspace":
          strike(audio, out, voice, 0.8);
          break;
        default:
          strike(audio, out, voice, 1);
      }
      return true;
    },
    dispose() {
      if (ctx) {
        ctx.close?.();
        ctx = null;
        master = null;
      }
    },
    get context() {
      return ctx;
    },
  };
}

module.exports = { createEngine, VOICES, roomResponse, seededRandom };
