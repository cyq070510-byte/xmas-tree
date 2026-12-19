import { CONFIG } from '../config.js';

const NOTE_SEMITONES = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11
};

export function noteToFreq(noteName) {
  if (!noteName || noteName === 'R') return 0;
  const match = /^([A-G][#b]?)(-?\d)$/.exec(String(noteName).trim());
  if (!match) return 0;
  const semi = NOTE_SEMITONES[match[1]];
  const oct = Number(match[2]);
  if (semi === undefined || !Number.isFinite(oct)) return 0;
  const midi = (oct + 1) * 12 + semi;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// 柔和 C 大调铺底和弦组（温暖低音区，不抢音乐盒主旋律）
const CHORDS = {
  C: ['C3', 'G3', 'E4'].map(noteToFreq),
  F: ['F3', 'A3', 'C4'].map(noteToFreq),
  G7: ['G3', 'B3', 'D4'].map(noteToFreq),
  D7: ['D3', 'F#3', 'A3'].map(noteToFreq)
};

/**
 * 《平安夜》C 大调，6/8 拍，时值单位 = 八分音符，速度约 60 个附点四分音符/分（180 八分音符/分）
 * 逐小节核对与标准格鲁伯旋律完全一致
 */
const SILENT_NIGHT_EVENTS = [
  // Bar 1 (C)
  { note: 'G4', dur: 1.5, chord: 'C', chordDur: 6 },
  { note: 'A4', dur: 0.5 },
  { note: 'G4', dur: 1 },
  { note: 'E4', dur: 3 },
  // Bar 2 (C)
  { note: 'G4', dur: 1.5, chord: 'C', chordDur: 6 },
  { note: 'A4', dur: 0.5 },
  { note: 'G4', dur: 1 },
  { note: 'E4', dur: 3 },
  // Bar 3 (G7)
  { note: 'D5', dur: 2, chord: 'G7', chordDur: 6 },
  { note: 'D5', dur: 1 },
  { note: 'B4', dur: 3 },
  // Bar 4 (C)
  { note: 'C5', dur: 2, chord: 'C', chordDur: 6 },
  { note: 'C5', dur: 1 },
  { note: 'G4', dur: 3 },
  // Bar 5 (F)
  { note: 'A4', dur: 2, chord: 'F', chordDur: 6 },
  { note: 'A4', dur: 1 },
  { note: 'C5', dur: 1.5 },
  { note: 'B4', dur: 0.5 },
  { note: 'A4', dur: 1 },
  // Bar 6 (C)
  { note: 'G4', dur: 1.5, chord: 'C', chordDur: 6 },
  { note: 'A4', dur: 0.5 },
  { note: 'G4', dur: 1 },
  { note: 'E4', dur: 3 },
  // Bar 7 (F)
  { note: 'A4', dur: 2, chord: 'F', chordDur: 6 },
  { note: 'A4', dur: 1 },
  { note: 'C5', dur: 1.5 },
  { note: 'B4', dur: 0.5 },
  { note: 'A4', dur: 1 },
  // Bar 8 (C)
  { note: 'G4', dur: 1.5, chord: 'C', chordDur: 6 },
  { note: 'A4', dur: 0.5 },
  { note: 'G4', dur: 1 },
  { note: 'E4', dur: 3 },
  // Bar 9 (G7)
  { note: 'D5', dur: 2, chord: 'G7', chordDur: 6 },
  { note: 'D5', dur: 1 },
  { note: 'F5', dur: 1.5 },
  { note: 'D5', dur: 0.5 },
  { note: 'B4', dur: 1 },
  // Bar 10 (C)
  { note: 'C5', dur: 3, chord: 'C', chordDur: 6 },
  { note: 'E5', dur: 3 },
  // Bar 11 (C -> G7)
  { note: 'C5', dur: 1, chord: 'C', chordDur: 3 },
  { note: 'G4', dur: 1 },
  { note: 'E4', dur: 1 },
  { note: 'G4', dur: 1.5, chord: 'G7', chordDur: 3 },
  { note: 'F4', dur: 0.5 },
  { note: 'D4', dur: 1 },
  // Bar 12 (C)
  { note: 'C4', dur: 6, chord: 'C', chordDur: 6 }
];

/**
 * 《铃儿响叮当》副歌，C 大调，4/4 拍，时值单位 = 四分音符，速度 112 BPM
 * 逐小节核对与标准副歌完全一致
 */
const JINGLE_BELLS_FIRST_FOUR = [
  // Bar 1
  { note: 'E4', dur: 1, chord: 'C', chordDur: 4 },
  { note: 'E4', dur: 1 },
  { note: 'E4', dur: 2 },
  // Bar 2
  { note: 'E4', dur: 1, chord: 'C', chordDur: 4 },
  { note: 'E4', dur: 1 },
  { note: 'E4', dur: 2 },
  // Bar 3
  { note: 'E4', dur: 1, chord: 'C', chordDur: 4 },
  { note: 'G4', dur: 1 },
  { note: 'C4', dur: 1.5 },
  { note: 'D4', dur: 0.5 },
  // Bar 4
  { note: 'E4', dur: 4, chord: 'C', chordDur: 4 }
];

const JINGLE_BELLS_EVENTS = [
  ...JINGLE_BELLS_FIRST_FOUR,
  // Bar 5
  { note: 'F4', dur: 1, chord: 'F', chordDur: 4 },
  { note: 'F4', dur: 1 },
  { note: 'F4', dur: 1.5 },
  { note: 'F4', dur: 0.5 },
  // Bar 6
  { note: 'F4', dur: 1, chord: 'C', chordDur: 4 },
  { note: 'E4', dur: 1 },
  { note: 'E4', dur: 1 },
  { note: 'E4', dur: 0.5 },
  { note: 'E4', dur: 0.5 },
  // Bar 7
  { note: 'E4', dur: 1, chord: 'D7', chordDur: 4 },
  { note: 'D4', dur: 1 },
  { note: 'D4', dur: 1 },
  { note: 'E4', dur: 1 },
  // Bar 8
  { note: 'D4', dur: 2, chord: 'G7', chordDur: 4 },
  { note: 'G4', dur: 2 },
  // Bars 9-12: 完整重复前四小节
  ...JINGLE_BELLS_FIRST_FOUR,
  // Bar 13
  { note: 'F4', dur: 1, chord: 'F', chordDur: 4 },
  { note: 'F4', dur: 1 },
  { note: 'F4', dur: 1.5 },
  { note: 'F4', dur: 0.5 },
  // Bar 14
  { note: 'F4', dur: 1, chord: 'C', chordDur: 4 },
  { note: 'E4', dur: 1 },
  { note: 'E4', dur: 1 },
  { note: 'E4', dur: 0.5 },
  { note: 'E4', dur: 0.5 },
  // Bar 15
  { note: 'G4', dur: 1, chord: 'G7', chordDur: 4 },
  { note: 'G4', dur: 1 },
  { note: 'F4', dur: 1 },
  { note: 'D4', dur: 1 },
  // Bar 16
  { note: 'C4', dur: 4, chord: 'C', chordDur: 4 }
];

function buildPlaylist() {
  const snUnitSec = 60 / (CONFIG.audio.silentNightDottedBpm * 3); // 6/8 八分音符时值 ≈ 0.3333s
  const jbUnitSec = 60 / CONFIG.audio.jingleBellsBpm; // 4/4 四分音符时值 ≈ 0.5357s

  return [
    {
      id: 'silent-night',
      title: '平安夜',
      unitSec: snUnitSec,
      articulation: 0.94,
      velocityBase: 0.78,
      events: SILENT_NIGHT_EVENTS
    },
    {
      id: 'jingle-bells',
      title: '铃儿响叮当',
      unitSec: jbUnitSec,
      articulation: 0.84,
      velocityBase: 0.86,
      events: JINGLE_BELLS_EVENTS
    }
  ];
}

/**
 * 背景音乐前瞻调度器（setTimeout 25ms + 提前 100ms 排音）：
 * - 循环：《平安夜》 -> 停顿 2 秒 -> 《铃儿响叮当》 -> 停顿 2 秒 -> 回到开头
 * - 音乐按钮开关 0.6s 平滑淡入淡出
 * - 每个音符精准同步派发 onNote 事件，驱动圣诞树灯光脉动与极光亮度起伏
 */
export class MusicPlayer {
  constructor(audioEngine, { onNote = null } = {}) {
    this.audio = audioEngine;
    this.onNote = onNote;
    this.playlist = buildPlaylist();

    this.isPlaying = false;
    this._bgPaused = false;
    this._songIdx = 0;
    this._eventIdx = 0;
    this._nextNoteTime = 0;
    this._timerId = null;
    this._stopTimerId = null;
    this._pendingNoteTimers = new Set();
  }

  start() {
    const ctx = this.audio.unlock();
    if (!ctx) return false;

    if (this._stopTimerId) {
      clearTimeout(this._stopTimerId);
      this._stopTimerId = null;
    }

    this.isPlaying = true;
    this.audio.setMusicEnabled(true, CONFIG.audio.fadeDurationSec);

    if (!this._timerId) {
      this._nextNoteTime = ctx.currentTime + 0.08;
      this._tick();
    }
    return true;
  }

  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;

    this.audio.setMusicEnabled(false, CONFIG.audio.fadeDurationSec);
    this._clearScheduler();

    // 淡出完成后复位小节起始点，下次开启自然从头起奏
    this._stopTimerId = setTimeout(() => {
      this._stopTimerId = null;
      if (!this.isPlaying) {
        this._songIdx = 0;
        this._eventIdx = 0;
      }
    }, Math.round(CONFIG.audio.fadeDurationSec * 1000) + 40);
  }

  toggle() {
    if (this.isPlaying) {
      this.stop();
      return false;
    }
    return this.start();
  }

  setBackgroundPaused(paused) {
    this._bgPaused = Boolean(paused);
    if (paused) {
      this._clearScheduler();
    } else if (this.isPlaying && this.audio.ctx) {
      this._nextNoteTime = this.audio.ctx.currentTime + 0.12;
      this._tick();
    }
  }

  _clearScheduler() {
    if (this._timerId) {
      clearTimeout(this._timerId);
      this._timerId = null;
    }
    for (const id of this._pendingNoteTimers) {
      clearTimeout(id);
    }
    this._pendingNoteTimers.clear();
  }

  _tick() {
    if (!this.isPlaying || this._bgPaused || !this.audio.ctx) return;

    const now = this.audio.ctx.currentTime;
    const lookAhead = CONFIG.audio.scheduleAheadSec ?? 0.1;

    // 若浏览器切后台回来导致 nextNoteTime 严重落后，直接校准到当前时刻防止音符堆叠连发
    if (this._nextNoteTime < now - 0.15) {
      this._nextNoteTime = now + 0.04;
    }

    while (this._nextNoteTime < now + lookAhead) {
      this._scheduleNextEvent();
    }

    this._timerId = setTimeout(() => this._tick(), CONFIG.audio.schedulerIntervalMs ?? 25);
  }

  _scheduleNextEvent() {
    const song = this.playlist[this._songIdx];
    if (!song) return;

    const ev = song.events[this._eventIdx];
    const t = this._nextNoteTime;
    const durSec = ev.dur * song.unitSec;
    const freq = noteToFreq(ev.note);

    // 1) 音乐盒主旋律（演奏记谱高音区 + 极轻高八度晶莹泛音，在手机外放上同样清澈动听）
    if (freq > 0) {
      const accent = ev.chord ? 1.06 : 0.94;
      const vel = Math.min(1, song.velocityBase * accent);
      this.audio.playMusicBox(freq, t, durSec * song.articulation, vel, 'music');
      // 弱音量高八度星尘泛音增强音乐盒晶莹感
      this.audio.playMusicBox(freq * 2, t, durSec * 0.65, vel * 0.18, 'music');
    }

    // 2) 每小节轻柔铺底和弦
    if (ev.chord && CHORDS[ev.chord]) {
      const chordDurSec = (ev.chordDur || 4) * song.unitSec;
      this.audio.playPadChord(CHORDS[ev.chord], t, chordDurSec * 1.05, 0.34, 'music');
    }

    // 3) 精准同步音符事件到画面（驱动树灯轻脉动与自动极光起伏）
    if (this.onNote && freq > 0 && this.audio.ctx) {
      const delayMs = Math.max(0, Math.round((t - this.audio.ctx.currentTime) * 1000));
      const payload = {
        songId: song.id,
        songTitle: song.title,
        note: ev.note,
        freq,
        durationSec: durSec,
        isDownbeat: Boolean(ev.chord),
        energy: ev.chord ? 0.95 : 0.62
      };
      const tid = setTimeout(() => {
        this._pendingNoteTimers.delete(tid);
        if (this.isPlaying && !this._bgPaused) {
          this.onNote(payload);
        }
      }, delayMs);
      this._pendingNoteTimers.add(tid);
    }

    // 推进到下一个音符或下一首（曲间停顿 2 秒）
    this._nextNoteTime += durSec;
    this._eventIdx += 1;

    if (this._eventIdx >= song.events.length) {
      this._eventIdx = 0;
      this._songIdx = (this._songIdx + 1) % this.playlist.length;
      this._nextNoteTime += CONFIG.audio.songGapSec ?? 2.0;
    }
  }

  getScoreSummary() {
    return this.playlist.map((song) => {
      const totalUnits = song.events.reduce((acc, ev) => acc + ev.dur, 0);
      return {
        id: song.id,
        title: song.title,
        noteCount: song.events.length,
        totalUnits,
        durationSec: Number((totalUnits * song.unitSec).toFixed(2))
      };
    });
  }

  dispose() {
    this.isPlaying = false;
    this._clearScheduler();
    if (this._stopTimerId) {
      clearTimeout(this._stopTimerId);
      this._stopTimerId = null;
    }
  }
}
