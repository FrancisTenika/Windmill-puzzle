(() => {
  'use strict';

  const LOGICAL_W = 1120;
  const LOGICAL_H = 600;
  const SAVE_KEY = 'windmill_puzzle_save_v1';
  const DEG_TO_RAD = Math.PI / 180;

  // ---------------------------------------------------------------------------
  // 1. PERSISTENCE (LEVEL UNLOCKING & SCORES)
  // ---------------------------------------------------------------------------
  function loadSave() {
    const defaults = {
      unlockedLevel: 1,
      completed: {}, // { [levelNum]: { score, stars } }
      soundEnabled: true
    };
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        unlockedLevel: Math.min(5, Math.max(1, Number(parsed.unlockedLevel) || 1)),
        completed: parsed.completed && typeof parsed.completed === 'object' ? parsed.completed : {},
        soundEnabled: parsed.soundEnabled !== false
      };
    } catch {
      return defaults;
    }
  }

  function persistSave(save) {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(save));
    } catch {
      // Ignore storage quota errors
    }
  }

  // ---------------------------------------------------------------------------
  // 2. WEB AUDIO SOUND SYNTHESIZER
  // ---------------------------------------------------------------------------
  class SoundEngine {
    constructor(enabled = true) {
      this.enabled = enabled;
      this.ctx = null;
      this.lastZapAt = 0;
      this.lastChargeAt = 0;
      this.lastRejectAt = 0;
    }

    _ensureCtx() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    _tone(freq, dur, type = 'sine', gainVal = 0.08, slideTo = null, delay = 0) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), now + dur);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainVal, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    playClick() {
      this._tone(520, 0.06, 'triangle', 0.06, 680);
    }

    playRotate(dir = 1) {
      this._tone(dir > 0 ? 390 : 330, 0.09, 'triangle', 0.075, dir > 0 ? 520 : 270);
    }

    playChargeTick() {
      const t = performance.now();
      if (t - this.lastChargeAt < 110) return;
      this.lastChargeAt = t;
      this._tone(580, 0.07, 'sine', 0.04, 700);
    }

    playMachinePowered(order = 1) {
      const base = 440 + ((order || 1) - 1) * 65;
      this._tone(base, 0.14, 'triangle', 0.09);
      this._tone(base * 1.25, 0.16, 'triangle', 0.09, null, 0.07);
      this._tone(base * 1.5, 0.24, 'sine', 0.1, null, 0.14);
    }

    playStarPickup() {
      this._tone(784, 0.1, 'sine', 0.08);
      this._tone(988, 0.12, 'sine', 0.08, null, 0.06);
      this._tone(1318, 0.2, 'triangle', 0.09, null, 0.12);
    }

    playHazardBuzz() {
      const t = performance.now();
      if (t - this.lastZapAt < 150) return;
      this.lastZapAt = t;
      this._tone(165, 0.12, 'sawtooth', 0.06, 95);
    }

    playSurge() {
      this._tone(220, 0.35, 'sawtooth', 0.1, 65);
      this._tone(150, 0.4, 'square', 0.07, 55, 0.06);
    }

    playWrongOrder() {
      const t = performance.now();
      if (t - this.lastRejectAt < 350) return;
      this.lastRejectAt = t;
      this._tone(210, 0.1, 'square', 0.055, 175);
      this._tone(175, 0.12, 'square', 0.055, 145, 0.09);
    }

    playLevelComplete() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => this._tone(n, 0.22, 'triangle', 0.1, null, i * 0.09));
    }

    playVictory() {
      const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
      notes.forEach((n, i) => this._tone(n, 0.28, 'triangle', 0.11, null, i * 0.095));
    }
  }

  // ---------------------------------------------------------------------------
  // 3. PROCEDURAL SPRITE ATLAS (OFFSCREEN CANVASES FOR SPRITE RENDER & COLLISION)
  // ---------------------------------------------------------------------------
  function makeSprite(w, h, drawFn) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    drawFn(ctx, w, h);
    return c;
  }

  function createSprites() {
    const sprites = {};

    // Emitter base
    sprites.emitterBase = makeSprite(72, 72, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      c.fillStyle = 'rgba(6, 15, 32, 0.45)';
      c.beginPath(); c.arc(cx, cy + 4, 28, 0, Math.PI * 2); c.fill();

      const grad = c.createRadialGradient(cx - 6, cy - 6, 4, cx, cy, 27);
      grad.addColorStop(0, '#67e8f9');
      grad.addColorStop(0.55, '#0284c7');
      grad.addColorStop(1, '#0c4a6e');
      c.fillStyle = grad;
      c.beginPath(); c.arc(cx, cy, 26, 0, Math.PI * 2); c.fill();

      c.lineWidth = 3;
      c.strokeStyle = '#bae6fd';
      c.stroke();

      // Inner turbine core
      c.fillStyle = '#e0f2fe';
      c.beginPath(); c.arc(cx, cy, 10, 0, Math.PI * 2); c.fill();
    });

    // Emitter nozzle (points East at 0 deg)
    sprites.emitterNozzle = makeSprite(80, 44, (c) => {
      c.fillStyle = '#0369a1';
      c.strokeStyle = '#7dd3fc';
      c.lineWidth = 2.5;
      c.beginPath();
      c.roundRect(36, 10, 36, 24, 6);
      c.fill();
      c.stroke();

      // Tip flare
      c.fillStyle = '#38bdf8';
      c.beginPath();
      c.moveTo(68, 7);
      c.lineTo(78, 22);
      c.lineTo(68, 37);
      c.closePath();
      c.fill();
    });

    // Windmill Base (normal & splitter)
    const drawWindmillBase = (accent, rim) => makeSprite(72, 72, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      c.fillStyle = 'rgba(0, 0, 0, 0.35)';
      c.beginPath(); c.arc(cx, cy + 4, 27, 0, Math.PI * 2); c.fill();

      const g = c.createRadialGradient(cx - 5, cy - 6, 3, cx, cy, 26);
      g.addColorStop(0, accent);
      g.addColorStop(1, '#1e293b');
      c.fillStyle = g;
      c.beginPath(); c.arc(cx, cy, 25, 0, Math.PI * 2); c.fill();

      c.lineWidth = 3;
      c.strokeStyle = rim;
      c.stroke();
    });
    sprites.windmillBaseNormal = drawWindmillBase('#38bdf8', '#bae6fd');
    sprites.windmillBaseSplitter = drawWindmillBase('#fbbf24', '#fde68a');

    // Windmill Rotor Blades
    const drawRotor = (blade1, blade2) => makeSprite(76, 76, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      for (let i = 0; i < 4; i++) {
        c.save();
        c.translate(cx, cy);
        c.rotate((i * Math.PI) / 2);
        c.fillStyle = i % 2 === 0 ? blade1 : blade2;
        c.strokeStyle = 'rgba(15, 23, 42, 0.55)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(0, -3);
        c.quadraticCurveTo(18, -11, 33, -4);
        c.quadraticCurveTo(35, 3, 28, 6);
        c.quadraticCurveTo(14, 6, 0, 3);
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
      }
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(cx, cy, 6.5, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#0f172a';
      c.lineWidth = 2;
      c.stroke();
    });
    sprites.rotorNormal = drawRotor('#e0f2fe', '#7dd3fc');
    sprites.rotorSplitter = drawRotor('#fef08a', '#f59e0b');

    // Machine Sprites (Unpowered & Powered)
    const drawMachine = (powered) => makeSprite(76, 76, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      c.fillStyle = 'rgba(0,0,0,0.4)';
      c.beginPath(); c.roundRect(10, 14, 56, 56, 14); c.fill();

      const grad = c.createLinearGradient(10, 10, 66, 66);
      if (powered) {
        grad.addColorStop(0, '#4ade80');
        grad.addColorStop(1, '#15803d');
      } else {
        grad.addColorStop(0, '#475569');
        grad.addColorStop(1, '#1e293b');
      }
      c.fillStyle = grad;
      c.beginPath(); c.roundRect(10, 10, 56, 56, 14); c.fill();

      c.lineWidth = 3;
      c.strokeStyle = powered ? '#bbf7d0' : '#94a3b8';
      c.stroke();

      // Inner gear ring
      c.strokeStyle = powered ? '#fef08a' : '#64748b';
      c.lineWidth = 3;
      c.beginPath(); c.arc(cx, cy, 16, 0, Math.PI * 2); c.stroke();

      // Core bulb
      c.fillStyle = powered ? '#fde047' : '#334155';
      c.beginPath(); c.arc(cx, cy, 8, 0, Math.PI * 2); c.fill();
    });
    sprites.machineIdle = drawMachine(false);
    sprites.machinePowered = drawMachine(true);

    // Wind Packet Sprites
    sprites.windPacket = makeSprite(26, 26, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      const g = c.createRadialGradient(cx, cy, 2, cx, cy, 12);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45, '#67e8f9');
      g.addColorStop(1, 'rgba(56, 189, 248, 0)');
      c.fillStyle = g;
      c.beginPath(); c.arc(cx, cy, 12, 0, Math.PI * 2); c.fill();

      c.strokeStyle = '#e0f2fe';
      c.lineWidth = 2;
      c.beginPath();
      c.arc(cx, cy, 6, -0.5, 2.2);
      c.stroke();
    });

    sprites.windPacketSplit = makeSprite(26, 26, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      const g = c.createRadialGradient(cx, cy, 2, cx, cy, 12);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45, '#fde047');
      g.addColorStop(1, 'rgba(251, 191, 36, 0)');
      c.fillStyle = g;
      c.beginPath(); c.arc(cx, cy, 12, 0, Math.PI * 2); c.fill();
    });

    // Static Hazard (Spark Coil)
    sprites.hazard = makeSprite(64, 64, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      const g = c.createRadialGradient(cx, cy, 4, cx, cy, 29);
      g.addColorStop(0, '#fda4af');
      g.addColorStop(0.5, '#e11d48');
      g.addColorStop(1, 'rgba(136, 19, 55, 0.25)');
      c.fillStyle = g;
      c.beginPath(); c.arc(cx, cy, 28, 0, Math.PI * 2); c.fill();

      // Spikes
      c.fillStyle = '#fb7185';
      for (let i = 0; i < 8; i++) {
        c.save();
        c.translate(cx, cy);
        c.rotate((i * Math.PI) / 4);
        c.beginPath();
        c.moveTo(17, -4);
        c.lineTo(27, 0);
        c.lineTo(17, 4);
        c.closePath();
        c.fill();
        c.restore();
      }

      c.fillStyle = '#4c0519';
      c.strokeStyle = '#fecdd3';
      c.lineWidth = 2.5;
      c.beginPath(); c.arc(cx, cy, 14, 0, Math.PI * 2); c.fill(); c.stroke();

      // Lightning bolt
      c.fillStyle = '#fef08a';
      c.beginPath();
      c.moveTo(cx + 2, cy - 8);
      c.lineTo(cx - 5, cy + 1);
      c.lineTo(cx + 1, cy + 1);
      c.lineTo(cx - 2, cy + 8);
      c.lineTo(cx + 6, cy - 1);
      c.lineTo(cx, cy - 1);
      c.closePath();
      c.fill();
    });

    // Moving Obstacle (Storm Drone)
    sprites.drone = makeSprite(64, 64, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      c.fillStyle = 'rgba(0,0,0,0.35)';
      c.beginPath(); c.arc(cx, cy + 4, 24, 0, Math.PI * 2); c.fill();

      const grad = c.createLinearGradient(12, 12, 52, 52);
      grad.addColorStop(0, '#c084fc');
      grad.addColorStop(1, '#581c87');
      c.fillStyle = grad;
      c.strokeStyle = '#f3e8ff';
      c.lineWidth = 2.5;
      c.beginPath();
      c.moveTo(cx, 8);
      c.lineTo(54, cy);
      c.lineTo(cx, 56);
      c.lineTo(10, cy);
      c.closePath();
      c.fill();
      c.stroke();

      c.fillStyle = '#f43f5e';
      c.beginPath(); c.arc(cx, cy, 8, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffe4e6';
      c.beginPath(); c.arc(cx - 2, cy - 2, 2.5, 0, Math.PI * 2); c.fill();
    });

    // Bonus Star Sprite
    sprites.star = makeSprite(40, 40, (c, w, h) => {
      const cx = w / 2, cy = h / 2;
      c.fillStyle = '#fde047';
      c.strokeStyle = '#f59e0b';
      c.lineWidth = 2;
      c.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 15 : 6.5;
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
      c.fill();
      c.stroke();
    });

    return sprites;
  }

  // ---------------------------------------------------------------------------
  // 4. 5 PLAYABLE LEVEL DEFINITIONS
  // ---------------------------------------------------------------------------
  const LEVELS = [
    {
      id: 1,
      name: 'Wind Basics',
      shortDesc: 'Tutorial: redirect wind streams and power multiple machines.',
      hint: 'Click Windmill 1 to power Machine A, then redirect it to Windmill 2 → Machine B!',
      tags: ['Tutorial', 'Redirection'],
      theme: 'meadow',
      parTime: 25,
      emitters: [
        { id: 'e1', x: 110, y: 300, angle: 0, rotating: false }
      ],
      windmills: [
        { id: 'w1', x: 360, y: 300, angle: 180, isSplitter: false },
        { id: 'w2', x: 640, y: 300, angle: 270, isSplitter: false }
      ],
      machines: [
        { id: 'm1', label: 'A', x: 360, y: 125, order: null },
        { id: 'm2', label: 'B', x: 840, y: 500, order: null }
      ],
      walls: [
        { x: 616, y: 100, w: 48, h: 72 }
      ],
      hazards: [],
      movingObstacles: [],
      timedHazards: [],
      stars: [
        { id: 's1', x: 360, y: 212 },
        { id: 's2', x: 740, y: 400 }
      ],
      tutorials: [
        { x: 360, y: 370, text: 'Click windmill to rotate +45°' },
        { x: 840, y: 432, text: 'Power all machines to 100%' }
      ]
    },
    {
      id: 2,
      name: 'Hazard Challenge',
      shortDesc: 'Competing hazards, splitter vanes, and careful wind redirection.',
      hint: 'Thread 45° diagonals between Spark Coils! Align the Gold Splitter East to split ±45°.',
      tags: ['Hazards', 'Splitter'],
      theme: 'canyon',
      parTime: 40,
      emitters: [
        { id: 'e1', x: 95, y: 300, angle: 0, rotating: false }
      ],
      windmills: [
        { id: 'w1', x: 260, y: 300, angle: 180, isSplitter: false },
        { id: 'w2', x: 430, y: 130, angle: 180, isSplitter: false },
        { id: 'w3', x: 630, y: 330, angle: 270, isSplitter: true }
      ],
      machines: [
        { id: 'm1', label: 'A', x: 440, y: 480, order: null },
        { id: 'm2', label: 'B', x: 830, y: 130, order: null },
        { id: 'm3', label: 'C', x: 810, y: 510, order: null }
      ],
      walls: [
        { x: 155, y: 450, w: 60, h: 60 }
      ],
      hazards: [
        { id: 'h1', x: 440, y: 300 },
        { id: 'h2', x: 260, y: 130 },
        { id: 'h3', x: 600, y: 130 },
        { id: 'h4', x: 630, y: 490 },
        { id: 'h5', x: 880, y: 330 }
      ],
      movingObstacles: [],
      timedHazards: [],
      stars: [
        { id: 's1', x: 345, y: 215 },
        { id: 's2', x: 530, y: 230 },
        { id: 's3', x: 720, y: 420 }
      ]
    },
    {
      id: 3,
      name: 'Storm Factory',
      shortDesc: 'Unique rotating winds, moving drones, and ordered machines (#1 → #3).',
      hint: 'Power machines strictly in order (#1 → #2 → #3) while timing the Storm Drones!',
      tags: ['Rotating Wind', 'Ordered'],
      theme: 'storm',
      parTime: 55,
      emitters: [
        { id: 'e1', x: 200, y: 300, angle: 180, rotating: true, rotateSpeed: 36 }
      ],
      windmills: [
        { id: 'w1', x: 200, y: 115, angle: 180, isSplitter: false },
        { id: 'w2', x: 410, y: 300, angle: 90, isSplitter: false },
        { id: 'w3', x: 200, y: 485, angle: 180, isSplitter: false },
        { id: 'w4', x: 430, y: 485, angle: 270, isSplitter: false }
      ],
      machines: [
        { id: 'm1', label: '1', x: 430, y: 115, order: 1 },
        { id: 'm2', label: '2', x: 900, y: 300, order: 2 },
        { id: 'm3', label: '3', x: 900, y: 485, order: 3 }
      ],
      walls: [
        { x: 315, y: 175, w: 46, h: 86 },
        { x: 410, y: 345, w: 46, h: 66 }
      ],
      hazards: [
        { id: 'h1', x: 410, y: 210 },
        { id: 'h2', x: 540, y: 195 }
      ],
      movingObstacles: [
        { id: 'd1', x1: 650, y1: 195, x2: 650, y2: 395, period: 3.4 },
        { id: 'd2', x1: 680, y1: 405, x2: 680, y2: 555, period: 4.1 }
      ],
      timedHazards: [],
      stars: [
        { id: 's1', x: 315, y: 115 },
        { id: 's2', x: 535, y: 300 },
        { id: 's3', x: 560, y: 485 }
      ]
    },
    {
      id: 4,
      name: 'Wind Maze',
      shortDesc: 'Blocked air paths, tight corridors, and adjustable windmills.',
      hint: 'Navigate wind around the stone walls and use the Gold Splitter to reach both targets!',
      tags: ['Maze Walls', '6 Windmills'],
      theme: 'citadel',
      parTime: 50,
      emitters: [
        { id: 'e1', x: 100, y: 120, angle: 0, rotating: false }
      ],
      windmills: [
        { id: 'w1', x: 300, y: 120, angle: 180, isSplitter: false },
        { id: 'w2', x: 300, y: 320, angle: 270, isSplitter: false },
        { id: 'w3', x: 560, y: 320, angle: 90, isSplitter: false },
        { id: 'w4', x: 560, y: 120, angle: 180, isSplitter: false },
        { id: 'w5', x: 780, y: 120, angle: 270, isSplitter: true },
        { id: 'w6', x: 780, y: 490, angle: 0, isSplitter: false }
      ],
      machines: [
        { id: 'm1', label: 'A', x: 980, y: 120, order: null },
        { id: 'm2', label: 'B', x: 200, y: 490, order: null }
      ],
      walls: [
        { x: 410, y: 40, w: 44, h: 220 },
        { x: 150, y: 390, w: 290, h: 44 },
        { x: 660, y: 195, w: 44, h: 225 },
        { x: 880, y: 380, w: 44, h: 185 },
        { x: 140, y: 195, w: 100, h: 44 }
      ],
      hazards: [
        { id: 'h1', x: 960, y: 300 },
        { id: 'h2', x: 495, y: 220 }
      ],
      movingObstacles: [],
      timedHazards: [],
      stars: [
        { id: 's1', x: 300, y: 220 },
        { id: 's2', x: 560, y: 220 },
        { id: 's3', x: 490, y: 490 }
      ]
    },
    {
      id: 5,
      name: 'Ultimate Challenge',
      shortDesc: 'Combines all mechanics with timed plasma gates and 4 ordered machines.',
      hint: 'Power #1 → #2 → #3 → #4 in order! Watch the Timed Gates (green = safe, red = danger).',
      tags: ['Timed Gates', 'All Mechanics'],
      theme: 'aurora',
      parTime: 85,
      emitters: [
        { id: 'e1', x: 95, y: 140, angle: 0, rotating: false },
        { id: 'e2', x: 700, y: 300, angle: 180, rotating: true, rotateSpeed: 34 }
      ],
      windmills: [
        { id: 'w1', x: 260, y: 140, angle: 180, isSplitter: false },
        { id: 'w2', x: 260, y: 470, angle: 180, isSplitter: false },
        { id: 'w3', x: 700, y: 125, angle: 270, isSplitter: false },
        { id: 'w4', x: 900, y: 300, angle: 270, isSplitter: false }
      ],
      machines: [
        { id: 'm1', label: '1', x: 550, y: 140, order: 1 },
        { id: 'm2', label: '2', x: 550, y: 470, order: 2 },
        { id: 'm3', label: '3', x: 1010, y: 125, order: 3 },
        { id: 'm4', label: '4', x: 900, y: 505, order: 4 }
      ],
      walls: [
        { x: 605, y: 190, w: 38, h: 220 },
        { x: 795, y: 215, w: 40, h: 46 },
        { x: 760, y: 375, w: 38, h: 52 }
      ],
      hazards: [
        { id: 'h1', x: 380, y: 285 },
        { id: 'h2', x: 1020, y: 300 }
      ],
      movingObstacles: [
        { id: 'd1', x1: 405, y1: 380, x2: 405, y2: 550, period: 3.3 },
        { id: 'd2', x1: 815, y1: 405, x2: 985, y2: 405, period: 3.8 }
      ],
      timedHazards: [
        { id: 'tg1', x: 410, y: 140, safeDuration: 2.7, dangerDuration: 2.0, phase: 0 },
        { id: 'tg2', x: 860, y: 125, safeDuration: 2.8, dangerDuration: 2.0, phase: 1.4 }
      ],
      stars: [
        { id: 's1', x: 260, y: 305 },
        { id: 's2', x: 480, y: 470 },
        { id: 's3', x: 935, y: 125 }
      ]
    }
  ];

  // Background color palettes per level theme
  const THEMES = {
    meadow: { top: '#0c4a6e', mid: '#0284c7', bot: '#14532d', grid: 'rgba(255,255,255,0.06)', hill1: '#15803d', hill2: '#166534' },
    canyon: { top: '#431407', mid: '#9a3412', bot: '#7c2d12', grid: 'rgba(254,215,170,0.06)', hill1: '#7c2d12', hill2: '#5c1d0c' },
    storm:  { top: '#0f172a', mid: '#1e1b4b', bot: '#312e81', grid: 'rgba(165,180,252,0.07)', hill1: '#1e1b4b', hill2: '#17153b' },
    citadel:{ top: '#042f2e', mid: '#0f766e', bot: '#064e3b', grid: 'rgba(153,246,228,0.06)', hill1: '#065f46', hill2: '#064e3b' },
    aurora: { top: '#090d24', mid: '#1e1b4b', bot: '#0f172a', grid: 'rgba(125,211,252,0.06)', hill1: '#1e293b', hill2: '#0f172a' }
  };

  // ---------------------------------------------------------------------------
  // 5. COLLISION HELPERS
  // ---------------------------------------------------------------------------
  function distSq(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    return dx * dx + dy * dy;
  }

  function circleCircleCollide(ax, ay, ar, bx, by, br) {
    const r = ar + br;
    return distSq(ax, ay, bx, by) <= r * r;
  }

  function circleRectCollide(cx, cy, cr, rx, ry, rw, rh) {
    const closestX = Math.max(rx, Math.min(cx, rx + rw));
    const closestY = Math.max(ry, Math.min(cy, ry + rh));
    return distSq(cx, cy, closestX, closestY) <= cr * cr;
  }

  function normalizeAngle(deg) {
    return ((deg % 360) + 360) % 360;
  }

  // ---------------------------------------------------------------------------
  // 6. MAIN GAME ENGINE
  // ---------------------------------------------------------------------------
  class WindmillGame {
    constructor() {
      this.canvas = document.getElementById('game-canvas');
      this.ctx = this.canvas.getContext('2d');
      this.sprites = createSprites();
      this.save = loadSave();
      this.sound = new SoundEngine(this.save.soundEnabled);

      // Screen mode: 'home' | 'howto' | 'levels' | 'playing' | 'paused' | 'complete' | 'victory'
      this.screen = 'home';
      this.howtoReturnTo = 'home';

      this.currentLevelIndex = 0;
      this.levelState = null;

      this.hoveredWindmillId = null;
      this.selectedWindmillId = null;
      this.shakeTimer = 0;
      this.lastTime = performance.now();

      // Home screen animated scenery state
      this.bgTime = 0;
      this.bgClouds = Array.from({ length: 7 }, (_, i) => ({
        x: (i * 190) % (LOGICAL_W + 120),
        y: 65 + (i % 4) * 55,
        speed: 14 + (i % 3) * 8,
        scale: 0.75 + (i % 3) * 0.25
      }));
      this.bgRibbons = Array.from({ length: 18 }, (_, i) => ({
        x: (i * 75) % LOGICAL_W,
        y: 90 + (i * 37) % 420,
        speed: 85 + (i % 5) * 24,
        len: 45 + (i % 4) * 18
      }));
      this.confetti = [];

      this._bindDOM();
      this._syncSoundUI();
      this._syncHomeSummary();
      this._renderLevelCards();
      this._showScreen('home');

      requestAnimationFrame((t) => this._loop(t));
    }

    // -------------------------------------------------------------------------
    // DOM WIRING
    // -------------------------------------------------------------------------
    _bindDOM() {
      this.els = {
        hudBar: document.getElementById('hud-bar'),
        bottomBar: document.getElementById('bottom-bar'),
        hudLevelNum: document.getElementById('hud-level-num'),
        hudLevelName: document.getElementById('hud-level-name'),
        hudScore: document.getElementById('hud-score'),
        hudObjectives: document.getElementById('hud-objectives-list'),
        hudOverloadWrap: document.getElementById('hud-overload-wrap'),
        hudOverloadFill: document.getElementById('hud-overload-fill'),
        levelHintText: document.getElementById('level-hint-text'),

        soundIcon: document.getElementById('sound-icon'),
        btnHomeSound: document.getElementById('btn-home-sound'),
        homeProgressSummary: document.getElementById('home-progress-summary'),

        homeScreen: document.getElementById('home-screen'),
        howtoScreen: document.getElementById('how-to-play-screen'),
        levelsScreen: document.getElementById('level-select-screen'),
        pauseOverlay: document.getElementById('pause-overlay'),
        completeOverlay: document.getElementById('level-complete-overlay'),
        victoryOverlay: document.getElementById('victory-overlay'),

        levelsGrid: document.getElementById('levels-grid'),
        campaignStats: document.getElementById('campaign-stats'),
        pauseLevelTitle: document.getElementById('pause-level-title'),

        compStarsRow: document.getElementById('complete-stars-row'),
        compLevelName: document.getElementById('complete-level-name'),
        compBaseScore: document.getElementById('comp-base-score'),
        compTimeBonus: document.getElementById('comp-time-bonus'),
        compCleanBonus: document.getElementById('comp-clean-bonus'),
        compTotalScore: document.getElementById('comp-total-score'),

        vicLevelScore: document.getElementById('vic-level-score'),
        vicTotalScore: document.getElementById('vic-total-score'),
        vicTotalStars: document.getElementById('vic-total-stars')
      };

      // Home Screen Buttons
      document.getElementById('btn-start-game').addEventListener('click', () => {
        this.sound.playClick();
        this._renderLevelCards();
        this._showScreen('levels');
      });

      document.getElementById('btn-how-to-play').addEventListener('click', () => {
        this.sound.playClick();
        this.howtoReturnTo = 'home';
        this._showScreen('howto');
      });

      this.els.btnHomeSound.addEventListener('click', () => this._toggleSound());

      // How To Play Buttons
      document.getElementById('btn-close-howto').addEventListener('click', () => {
        this.sound.playClick();
        this._showScreen(this.howtoReturnTo);
      });
      document.getElementById('btn-howto-play-now').addEventListener('click', () => {
        this.sound.playClick();
        if (this.howtoReturnTo === 'paused') {
          this._showScreen('paused');
        } else {
          this._renderLevelCards();
          this._showScreen('levels');
        }
      });

      // Level Select Buttons
      document.getElementById('btn-levels-howto').addEventListener('click', () => {
        this.sound.playClick();
        this.howtoReturnTo = 'levels';
        this._showScreen('howto');
      });
      document.getElementById('btn-levels-home').addEventListener('click', () => {
        this.sound.playClick();
        this._syncHomeSummary();
        this._showScreen('home');
      });
      document.getElementById('btn-reset-progress').addEventListener('click', () => {
        this.sound.playClick();
        this.save = { unlockedLevel: 1, completed: {}, soundEnabled: this.save.soundEnabled };
        persistSave(this.save);
        this._renderLevelCards();
        this._syncHomeSummary();
      });

      // HUD Buttons
      document.getElementById('btn-hud-levels').addEventListener('click', () => {
        this.sound.playClick();
        this._renderLevelCards();
        this._showScreen('levels');
      });
      document.getElementById('btn-sound').addEventListener('click', () => this._toggleSound());
      document.getElementById('btn-restart').addEventListener('click', () => {
        this.sound.playClick();
        this.startLevel(this.currentLevelIndex);
      });
      document.getElementById('btn-pause').addEventListener('click', () => {
        this.sound.playClick();
        if (this.screen === 'playing') this._showScreen('paused');
        else if (this.screen === 'paused') this._showScreen('playing');
      });

      // Pause Overlay Buttons
      document.getElementById('btn-resume').addEventListener('click', () => {
        this.sound.playClick();
        this._showScreen('playing');
      });
      document.getElementById('btn-pause-restart').addEventListener('click', () => {
        this.sound.playClick();
        this.startLevel(this.currentLevelIndex);
      });
      document.getElementById('btn-pause-howto').addEventListener('click', () => {
        this.sound.playClick();
        this.howtoReturnTo = 'paused';
        this._showScreen('howto');
      });
      document.getElementById('btn-pause-levels').addEventListener('click', () => {
        this.sound.playClick();
        this._renderLevelCards();
        this._showScreen('levels');
      });
      document.getElementById('btn-pause-home').addEventListener('click', () => {
        this.sound.playClick();
        this._syncHomeSummary();
        this._showScreen('home');
      });

      // Level Complete Overlay Buttons
      document.getElementById('btn-next-level').addEventListener('click', () => {
        this.sound.playClick();
        const nextIdx = this.currentLevelIndex + 1;
        if (nextIdx < LEVELS.length) {
          this.startLevel(nextIdx);
        }
      });
      document.getElementById('btn-replay-level').addEventListener('click', () => {
        this.sound.playClick();
        this.startLevel(this.currentLevelIndex);
      });
      document.getElementById('btn-complete-levels').addEventListener('click', () => {
        this.sound.playClick();
        this._renderLevelCards();
        this._showScreen('levels');
      });

      // Victory Overlay Buttons
      document.getElementById('btn-victory-levels').addEventListener('click', () => {
        this.sound.playClick();
        this._renderLevelCards();
        this._showScreen('levels');
      });
      document.getElementById('btn-victory-home').addEventListener('click', () => {
        this.sound.playClick();
        this._syncHomeSummary();
        this._showScreen('home');
      });

      // Canvas Mouse & Touch Input
      this.canvas.addEventListener('pointermove', (e) => this._onPointerMove(e));
      this.canvas.addEventListener('mouseleave', () => { this.hoveredWindmillId = null; });
      this.canvas.addEventListener('pointerdown', (e) => this._onCanvasClick(e));
      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

      // Keyboard Shortcuts
      window.addEventListener('keydown', (e) => {
        const key = e.key.toLowerCase();
        if (key === 'm') {
          this._toggleSound();
          return;
        }
        if (this.screen === 'playing') {
          if (key === 'p' || key === 'escape') {
            this.sound.playClick();
            this._showScreen('paused');
          } else if (key === 'r') {
            this.sound.playClick();
            this.startLevel(this.currentLevelIndex);
          } else if (key === 'e' || e.key === 'ArrowRight') {
            this._rotateActiveWindmill(1);
          } else if (key === 'q' || e.key === 'ArrowLeft') {
            this._rotateActiveWindmill(-1);
          }
        } else if (this.screen === 'paused') {
          if (key === 'p' || key === 'escape') {
            this.sound.playClick();
            this._showScreen('playing');
          }
        } else if (this.screen === 'howto' && key === 'escape') {
          this.sound.playClick();
          this._showScreen(this.howtoReturnTo);
        }
      });
    }

    _toggleSound() {
      this.save.soundEnabled = !this.save.soundEnabled;
      this.sound.enabled = this.save.soundEnabled;
      persistSave(this.save);
      this._syncSoundUI();
      if (this.save.soundEnabled) this.sound.playClick();
    }

    _syncSoundUI() {
      const on = this.save.soundEnabled;
      this.els.soundIcon.textContent = on ? '🔊' : '🔇';
      this.els.btnHomeSound.textContent = on ? '🔊 Sound: ON' : '🔇 Sound: OFF';
    }

    _syncHomeSummary() {
      const completedCount = Object.keys(this.save.completed).length;
      this.els.homeProgressSummary.textContent =
        `5 Levels • ${completedCount}/5 Completed • Level ${this.save.unlockedLevel} Unlocked`;
    }

    _showScreen(screenName) {
      this.screen = screenName;
      const overlays = {
        home: this.els.homeScreen,
        howto: this.els.howtoScreen,
        levels: this.els.levelsScreen,
        paused: this.els.pauseOverlay,
        complete: this.els.completeOverlay,
        victory: this.els.victoryOverlay
      };

      Object.entries(overlays).forEach(([name, el]) => {
        el.classList.toggle('active', name === screenName);
      });

      const inGame = ['playing', 'paused', 'complete', 'victory'].includes(screenName);
      this.els.hudBar.classList.toggle('hidden', !inGame);
      this.els.bottomBar.classList.toggle('hidden', !inGame);

      if (screenName === 'paused' && this.levelState) {
        this.els.pauseLevelTitle.textContent =
          `Level ${this.levelState.def.id}: ${this.levelState.def.name}`;
      }
    }

    _renderLevelCards() {
      const grid = this.els.levelsGrid;
      grid.innerHTML = '';

      let totalScore = 0;
      let totalStars = 0;

      LEVELS.forEach((lvl, idx) => {
        const isUnlocked = lvl.id <= this.save.unlockedLevel;
        const record = this.save.completed[lvl.id];
        const isCompleted = Boolean(record);

        if (record) {
          totalScore += record.score || 0;
          totalStars += record.stars || 0;
        }

        const card = document.createElement('button');
        card.type = 'button';
        card.className = `level-card ${isCompleted ? 'completed' : isUnlocked ? 'unlocked' : 'locked'}`;
        card.disabled = !isUnlocked;

        const statusBadge = isCompleted
          ? '<span class="level-status-badge badge-completed">✓ DONE</span>'
          : isUnlocked
            ? '<span class="level-status-badge badge-unlocked">UNLOCKED</span>'
            : '<span class="level-status-badge badge-locked">🔒 LOCKED</span>';

        const starsHtml = record
          ? '★'.repeat(record.stars) + '☆'.repeat(3 - record.stars)
          : '☆☆☆';

        card.innerHTML = `
          <div class="level-card-top">
            <span class="level-num-badge">${lvl.id}</span>
            ${statusBadge}
          </div>
          <h3>${lvl.name}</h3>
          <p class="level-card-desc">${isUnlocked ? lvl.shortDesc : `Complete Level ${lvl.id - 1} to unlock.`}</p>
          <div class="level-card-meta">
            <span class="stars-mini">${starsHtml}</span>
            <span>${record ? `Best: ${record.score}` : isUnlocked ? 'Click to Play' : 'Locked'}</span>
          </div>
        `;

        if (isUnlocked) {
          card.addEventListener('click', () => {
            this.sound.playClick();
            this.startLevel(idx);
          });
        }
        grid.appendChild(card);
      });

      this.els.campaignStats.textContent = `Campaign Score: ${totalScore} • Stars: ${totalStars} / ${LEVELS.length * 3}`;
    }

    // -------------------------------------------------------------------------
    // LEVEL INITIALIZATION & HUD STATE TRACKING
    // -------------------------------------------------------------------------
    startLevel(index) {
      this.currentLevelIndex = index;
      const def = LEVELS[index];

      this.levelState = {
        def,
        elapsed: 0,
        score: 0,
        overload: 0,
        cleanAirflow: true,
        surgeCount: 0,
        emitters: def.emitters.map((e) => ({
          ...e,
          currentAngle: e.angle,
          emitTimer: 0
        })),
        windmills: def.windmills.map((w) => ({
          ...w,
          targetAngle: w.angle,
          displayAngle: w.angle,
          rotorAngle: 0,
          spinBoost: 0
        })),
        machines: def.machines.map((m) => ({
          ...m,
          charge: 0,
          powered: false,
          gearAngle: 0,
          errorFlash: 0,
          pulseTimer: 0
        })),
        walls: def.walls.map((w) => ({ ...w })),
        hazards: def.hazards.map((h) => ({ ...h, pulse: Math.random() * 6 })),
        movingObstacles: def.movingObstacles.map((d) => ({
          ...d,
          x: d.x1,
          y: d.y1,
          t: 0
        })),
        timedHazards: def.timedHazards.map((tg) => ({
          ...tg,
          timer: tg.phase || 0,
          isDanger: false,
          progress: 0
        })),
        stars: def.stars.map((s) => ({ ...s, collected: false, bob: Math.random() * 6 })),
        packets: [],
        particles: [],
        popups: [],
        packetSeq: 0,
        lastHazardPenaltyAt: 0,
        completed: false
      };

      this.selectedWindmillId = this.levelState.windmills[0]?.id || null;
      this.hoveredWindmillId = null;
      this.confetti = [];

      // Update static HUD labels
      this.els.hudLevelNum.textContent = `LVL ${def.id}`;
      this.els.hudLevelName.textContent = def.name;
      this.els.levelHintText.textContent = def.hint;

      const hasHazards = def.hazards.length > 0 || def.timedHazards.length > 0;
      this.els.hudOverloadWrap.classList.toggle('hidden', !hasHazards);

      this._updateHUD();
      this._showScreen('playing');
    }

    _updateHUD() {
      const st = this.levelState;
      if (!st) return;

      this.els.hudScore.textContent = String(Math.max(0, Math.round(st.score)));
      this.els.hudOverloadFill.style.width = `${Math.min(100, Math.max(0, st.overload))}%`;

      // Rebuild / update objective pills
      const nextOrder = this._getNextRequiredOrder(st);
      const html = st.machines.map((m) => {
        const cls = m.powered
          ? 'obj-pill powered'
          : (m.order === null || m.order === nextOrder)
            ? 'obj-pill active-target'
            : 'obj-pill';
        const statusText = m.powered ? '✓' : `${Math.floor(m.charge)}%`;
        return `<span class="${cls}">#${m.label} ${statusText}</span>`;
      }).join('');
      this.els.hudObjectives.innerHTML = html;
    }

    _getNextRequiredOrder(st) {
      let minOrder = Infinity;
      for (const m of st.machines) {
        if (m.order !== null && !m.powered && m.order < minOrder) {
          minOrder = m.order;
        }
      }
      return minOrder === Infinity ? null : minOrder;
    }

    // -------------------------------------------------------------------------
    // POINTER & KEYBOARD CONTROLS
    // -------------------------------------------------------------------------
    _canvasCoords(e) {
      const rect = this.canvas.getBoundingClientRect();
      const scaleX = LOGICAL_W / rect.width;
      const scaleY = LOGICAL_H / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY
      };
    }

    _findWindmillAt(x, y) {
      if (!this.levelState) return null;
      for (const w of this.levelState.windmills) {
        if (distSq(x, y, w.x, w.y) <= 36 * 36) {
          return w;
        }
      }
      return null;
    }

    _onPointerMove(e) {
      if (this.screen !== 'playing' || !this.levelState) return;
      const pos = this._canvasCoords(e);
      const hit = this._findWindmillAt(pos.x, pos.y);
      this.hoveredWindmillId = hit ? hit.id : null;
      this.canvas.style.cursor = hit ? 'pointer' : 'default';
    }

    _onCanvasClick(e) {
      if (this.screen !== 'playing' || !this.levelState) return;
      const pos = this._canvasCoords(e);
      const hit = this._findWindmillAt(pos.x, pos.y);
      if (!hit) return;

      this.selectedWindmillId = hit.id;
      const dir = (e.button === 2 || e.shiftKey) ? -1 : 1;
      this._rotateWindmill(hit, dir);
    }

    _rotateActiveWindmill(dir) {
      if (!this.levelState) return;
      const targetId = this.hoveredWindmillId || this.selectedWindmillId;
      const wm = this.levelState.windmills.find((w) => w.id === targetId) || this.levelState.windmills[0];
      if (wm) {
        this.selectedWindmillId = wm.id;
        this._rotateWindmill(wm, dir);
      }
    }

    _rotateWindmill(wm, dir) {
      wm.targetAngle = normalizeAngle(wm.targetAngle + dir * 45);
      wm.angle = wm.targetAngle;
      this.sound.playRotate(dir);
      this._spawnBurst(wm.x, wm.y, wm.isSplitter ? '#fde047' : '#7dd3fc', 7, 70);
    }

    // -------------------------------------------------------------------------
    // SIMULATION UPDATE LOOP
    // -------------------------------------------------------------------------
    _loop(now) {
      const dt = Math.min(0.04, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.bgTime += dt;

      // Animate home clouds & ribbons
      for (const cl of this.bgClouds) {
        cl.x += cl.speed * dt;
        if (cl.x > LOGICAL_W + 120) cl.x = -120;
      }
      for (const rb of this.bgRibbons) {
        rb.x += rb.speed * dt;
        if (rb.x > LOGICAL_W + 80) rb.x = -rb.len - 20;
      }

      if (this.screen === 'playing' && this.levelState && !this.levelState.completed) {
        this._updatePlaying(dt);
      } else if (this.confetti.length > 0) {
        this._updateConfetti(dt);
      }

      if (this.shakeTimer > 0) {
        this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      }

      this._render();
      requestAnimationFrame((t) => this._loop(t));
    }

    _updatePlaying(dt) {
      const st = this.levelState;
      st.elapsed += dt;

      // 1. Update Windmills (smooth visual angle & spinning rotors)
      for (const wm of st.windmills) {
        let diff = wm.targetAngle - wm.displayAngle;
        if (diff > 180) diff -= 360;
        if (diff < -180) diff += 360;
        wm.displayAngle = normalizeAngle(wm.displayAngle + diff * Math.min(1, dt * 16));
        wm.spinBoost = Math.max(0, wm.spinBoost - dt * 3.5);
        wm.rotorAngle += (2.4 + wm.spinBoost * 5.2) * dt;
      }

      // 2. Update Emitters & Spawn Wind Packet Sprites
      for (const em of st.emitters) {
        if (em.rotating) {
          em.currentAngle = normalizeAngle(em.currentAngle + em.rotateSpeed * dt);
        }
        em.emitTimer += dt;
        const interval = 0.095;
        while (em.emitTimer >= interval) {
          em.emitTimer -= interval;
          this._spawnPacket(em.x, em.y, em.currentAngle, false, new Set(), 0);
        }
      }

      // 3. Update Moving Obstacles (Storm Drones)
      for (const d of st.movingObstacles) {
        d.t += dt;
        const wave = (1 - Math.cos((d.t / d.period) * Math.PI * 2)) * 0.5;
        d.x = d.x1 + (d.x2 - d.x1) * wave;
        d.y = d.y1 + (d.y2 - d.y1) * wave;
      }

      // 4. Update Timed Hazards (Plasma Gates)
      for (const tg of st.timedHazards) {
        const cycle = tg.safeDuration + tg.dangerDuration;
        tg.timer = (tg.timer + dt) % cycle;
        if (tg.timer < tg.safeDuration) {
          tg.isDanger = false;
          tg.progress = tg.timer / tg.safeDuration;
        } else {
          tg.isDanger = true;
          tg.progress = (tg.timer - tg.safeDuration) / tg.dangerDuration;
        }
      }

      // 5. Update Hazards & Stars bobbing
      for (const h of st.hazards) h.pulse += dt * 4;
      for (const s of st.stars) s.bob += dt * 3.2;

      // 6. Update Machines animation timers
      for (const m of st.machines) {
        if (m.powered) m.gearAngle += dt * 4.5;
        else if (m.charge > 0) m.gearAngle += dt * 1.4;
        if (m.errorFlash > 0) m.errorFlash = Math.max(0, m.errorFlash - dt);
        if (m.pulseTimer > 0) m.pulseTimer = Math.max(0, m.pulseTimer - dt);
      }

      // 7. Cool down Overload when clear
      if (st.overload > 0) {
        st.overload = Math.max(0, st.overload - 20 * dt);
      }

      // 8. Move Wind Packets & Resolve SPRITE COLLISIONS
      const nextPackets = [];
      const PACKET_R = 10;

      for (const p of st.packets) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;

        // Bounds check
        if (p.life <= 0 || p.x < -30 || p.x > LOGICAL_W + 30 || p.y < -30 || p.y > LOGICAL_H + 30) {
          continue;
        }

        let consumed = false;

        // A) Wall Sprite Collision (Circle vs AABB)
        for (const wall of st.walls) {
          if (circleRectCollide(p.x, p.y, PACKET_R, wall.x, wall.y, wall.w, wall.h)) {
            this._spawnBurst(p.x, p.y, '#cbd5e1', 4, 55);
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        // B) Moving Obstacle Sprite Collision
        for (const drone of st.movingObstacles) {
          if (circleCircleCollide(p.x, p.y, PACKET_R, drone.x, drone.y, 26)) {
            this._spawnBurst(p.x, p.y, '#c084fc', 5, 75);
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        // C) Static Hazard Sprite Collision
        for (const hz of st.hazards) {
          if (circleCircleCollide(p.x, p.y, PACKET_R, hz.x, hz.y, 26)) {
            this._handleHazardHit(hz.x, hz.y);
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        // D) Timed Hazard Gate Sprite Collision
        for (const tg of st.timedHazards) {
          if (tg.isDanger && circleCircleCollide(p.x, p.y, PACKET_R, tg.x, tg.y, 28)) {
            this._handleHazardHit(tg.x, tg.y);
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        // E) Bonus Star Pickup Collision (pass-through)
        for (const star of st.stars) {
          if (!star.collected && circleCircleCollide(p.x, p.y, PACKET_R, star.x, star.y, 18)) {
            star.collected = true;
            st.score += 100;
            this.sound.playStarPickup();
            this._spawnBurst(star.x, star.y, '#fde047', 14, 120);
            this._addPopup(star.x, star.y - 16, '+100 ★', '#fde047');
          }
        }

        // F) Machine Sprite Collision
        for (const m of st.machines) {
          if (circleCircleCollide(p.x, p.y, PACKET_R, m.x, m.y, 32)) {
            this._handleMachineHit(m, p);
            consumed = true;
            break;
          }
        }
        if (consumed) continue;

        // G) Windmill Sprite Collision (Redirect / Split)
        let splitChildren = null;
        for (const wm of st.windmills) {
          if (!p.visited.has(wm.id) && circleCircleCollide(p.x, p.y, PACKET_R, wm.x, wm.y, 30)) {
            p.visited.add(wm.id);
            wm.spinBoost = Math.min(2.4, wm.spinBoost + 0.55);

            if (p.bounces >= 10) {
              consumed = true;
              break;
            }

            if (wm.isSplitter) {
              const a1 = normalizeAngle(wm.angle - 45);
              const a2 = normalizeAngle(wm.angle + 45);
              const rad1 = a1 * DEG_TO_RAD;
              const speed = 330;
              p.x = wm.x + Math.cos(rad1) * 32;
              p.y = wm.y + Math.sin(rad1) * 32;
              p.vx = Math.cos(rad1) * speed;
              p.vy = Math.sin(rad1) * speed;
              p.split = true;
              p.bounces += 1;

              splitChildren = this._createPacketObject(
                wm.x, wm.y, a2, true, new Set(p.visited), p.bounces
              );
              this._spawnBurst(wm.x, wm.y, '#fde047', 3, 60);
            } else {
              const rad = wm.angle * DEG_TO_RAD;
              const speed = 330;
              p.x = wm.x + Math.cos(rad) * 32;
              p.y = wm.y + Math.sin(rad) * 32;
              p.vx = Math.cos(rad) * speed;
              p.vy = Math.sin(rad) * speed;
              p.bounces += 1;
              this._spawnBurst(wm.x, wm.y, '#7dd3fc', 2, 45);
            }
            break;
          }
        }
        if (consumed) continue;

        nextPackets.push(p);
        if (splitChildren) nextPackets.push(splitChildren);
      }
      st.packets = nextPackets;

      // 9. Update Particles & Floating Score Popups
      st.particles = st.particles.filter((pt) => {
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.life -= dt;
        return pt.life > 0;
      });
      st.popups = st.popups.filter((pp) => {
        pp.y -= 32 * dt;
        pp.life -= dt;
        return pp.life > 0;
      });

      this._updateHUD();

      // 10. Check Level Win Condition
      if (st.machines.length > 0 && st.machines.every((m) => m.powered)) {
        this._onLevelComplete();
      }
    }

    _createPacketObject(cx, cy, angleDeg, isSplit, visitedSet, bounces) {
      const rad = angleDeg * DEG_TO_RAD;
      const speed = 330;
      return {
        id: ++this.levelState.packetSeq,
        x: cx + Math.cos(rad) * 32,
        y: cy + Math.sin(rad) * 32,
        vx: Math.cos(rad) * speed,
        vy: Math.sin(rad) * speed,
        split: isSplit,
        visited: visitedSet,
        bounces,
        life: 4.5
      };
    }

    _spawnPacket(cx, cy, angleDeg, isSplit, visitedSet, bounces) {
      if (this.levelState.packets.length > 260) return;
      this.levelState.packets.push(
        this._createPacketObject(cx, cy, angleDeg, isSplit, visitedSet, bounces)
      );
    }

    _handleHazardHit(hx, hy) {
      const st = this.levelState;
      st.cleanAirflow = false;
      st.overload = Math.min(100, st.overload + 19);
      this.sound.playHazardBuzz();
      this._spawnBurst(hx, hy, '#fb7185', 8, 110);

      const now = performance.now();
      if (now - st.lastHazardPenaltyAt > 350) {
        st.lastHazardPenaltyAt = now;
        st.score = Math.max(0, st.score - 10);
        this._addPopup(hx, hy - 22, 'HAZARD! -10', '#fb7185');
      }

      if (st.overload >= 100) {
        // Power Surge!
        st.overload = 0;
        st.surgeCount += 1;
        st.score = Math.max(0, st.score - 100);
        for (const m of st.machines) {
          m.charge = 0;
          m.powered = false;
        }
        this.shakeTimer = 0.45;
        this.sound.playSurge();
        this._addPopup(LOGICAL_W / 2, 95, '⚡ POWER SURGE! MACHINES RESET ⚡', '#f43f5e');
      }
    }

    _handleMachineHit(machine, packet) {
      const st = this.levelState;
      if (machine.powered) {
        this._spawnBurst(packet.x, packet.y, '#86efac', 3, 50);
        return;
      }

      // Check strict order if applicable
      const nextRequired = this._getNextRequiredOrder(st);
      if (machine.order !== null && machine.order !== nextRequired) {
        machine.errorFlash = 0.65;
        this.sound.playWrongOrder();
        this._spawnBurst(machine.x, machine.y, '#fb7185', 6, 80);
        if (performance.now() - st.lastHazardPenaltyAt > 450) {
          st.lastHazardPenaltyAt = performance.now();
          this._addPopup(machine.x, machine.y - 44, `POWER #${nextRequired} FIRST!`, '#fca5a5');
        }
        return;
      }

      machine.charge = Math.min(100, machine.charge + 20);
      machine.pulseTimer = 0.2;
      st.score += 10;
      this.sound.playChargeTick();
      this._spawnBurst(packet.x, packet.y, '#4ade80', 5, 70);

      if (machine.charge >= 100) {
        machine.charge = 100;
        machine.powered = true;
        st.score += 150;
        this.sound.playMachinePowered(machine.order || 1);
        this._spawnBurst(machine.x, machine.y, '#fde047', 18, 150);
        this._addPopup(machine.x, machine.y - 45, `#${machine.label} POWERED! +150`, '#86efac');
      }
    }

    _onLevelComplete() {
      const st = this.levelState;
      st.completed = true;

      const baseScore = Math.max(0, Math.round(st.score));
      const timeBonus = Math.max(50, Math.round(Math.max(0, st.def.parTime * 1.8 - st.elapsed) * 8));
      const cleanBonus = st.cleanAirflow ? 200 : (st.surgeCount === 0 ? 75 : 0);
      const totalScore = baseScore + timeBonus + cleanBonus;

      const allStarsCollected = st.stars.every((s) => s.collected);
      let starsEarned = 1;
      if (st.surgeCount === 0 && (st.elapsed <= st.def.parTime * 1.4 || st.cleanAirflow)) starsEarned = 2;
      if (st.cleanAirflow && allStarsCollected) starsEarned = 3;
      else if (st.cleanAirflow && st.elapsed <= st.def.parTime) starsEarned = 3;

      // Save Progression: unlock next level ONLY after completing previous!
      const prev = this.save.completed[st.def.id];
      this.save.completed[st.def.id] = {
        score: Math.max(prev?.score || 0, totalScore),
        stars: Math.max(prev?.stars || 0, starsEarned)
      };
      if (st.def.id >= this.save.unlockedLevel && st.def.id < LEVELS.length) {
        this.save.unlockedLevel = st.def.id + 1;
      }
      persistSave(this.save);
      this._syncHomeSummary();

      // Spawn celebratory confetti
      this._spawnConfetti(90);

      if (st.def.id === LEVELS.length) {
        // Grand Victory Screen!
        this.sound.playVictory();
        let campaignScore = 0;
        let campaignStars = 0;
        for (const lvl of LEVELS) {
          const rec = this.save.completed[lvl.id];
          if (rec) {
            campaignScore += rec.score;
            campaignStars += rec.stars;
          }
        }
        this.els.vicLevelScore.textContent = String(totalScore);
        this.els.vicTotalScore.textContent = String(campaignScore);
        this.els.vicTotalStars.textContent = `${campaignStars} / ${LEVELS.length * 3} ★`;
        this._showScreen('victory');
      } else {
        this.sound.playLevelComplete();
        this.els.compStarsRow.textContent = '★'.repeat(starsEarned) + '☆'.repeat(3 - starsEarned);
        this.els.compLevelName.textContent = `Level ${st.def.id}: ${st.def.name}`;
        this.els.compBaseScore.textContent = String(baseScore);
        this.els.compTimeBonus.textContent = `+${timeBonus}`;
        this.els.compCleanBonus.textContent = `+${cleanBonus}`;
        this.els.compTotalScore.textContent = String(totalScore);
        this._showScreen('complete');
      }
    }

    // -------------------------------------------------------------------------
    // PARTICLES & CONFETTI
    // -------------------------------------------------------------------------
    _spawnBurst(x, y, color, count, speed) {
      if (!this.levelState) return;
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = speed * (0.4 + Math.random() * 0.7);
        this.levelState.particles.push({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: 0.25 + Math.random() * 0.25,
          maxLife: 0.5,
          r: 2.2 + Math.random() * 2.5,
          color
        });
      }
    }

    _addPopup(x, y, text, color) {
      if (!this.levelState) return;
      this.levelState.popups.push({ x, y, text, color, life: 1.15 });
    }

    _spawnConfetti(count) {
      const colors = ['#38bdf8', '#fde047', '#4ade80', '#fb7185', '#c084fc', '#fb923c'];
      this.confetti = Array.from({ length: count }, () => ({
        x: Math.random() * LOGICAL_W,
        y: -20 - Math.random() * 200,
        vx: (Math.random() - 0.5) * 120,
        vy: 110 + Math.random() * 140,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 8,
        w: 8 + Math.random() * 6,
        h: 5 + Math.random() * 4,
        color: colors[Math.floor(Math.random() * colors.length)]
      }));
    }

    _updateConfetti(dt) {
      for (const c of this.confetti) {
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.rot += c.vRot * dt;
        if (c.y > LOGICAL_H + 20) {
          c.y = -15;
          c.x = Math.random() * LOGICAL_W;
        }
      }
    }

    // -------------------------------------------------------------------------
    // RENDERING
    // -------------------------------------------------------------------------
    _render() {
      const ctx = this.ctx;
      ctx.save();

      if (this.shakeTimer > 0) {
        const mag = 7 * (this.shakeTimer / 0.45);
        ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
      }

      const showScenery = !this.levelState ||
        this.screen === 'home' ||
        this.screen === 'levels' ||
        (this.screen === 'howto' && this.howtoReturnTo !== 'paused');

      if (showScenery) {
        this._renderAnimatedHomeScenery(ctx);
      } else {
        this._renderLevel(ctx, this.levelState);
      }

      // Render Confetti if active
      if (this.confetti.length > 0 && ['complete', 'victory'].includes(this.screen)) {
        for (const c of this.confetti) {
          ctx.save();
          ctx.translate(c.x, c.y);
          ctx.rotate(c.rot);
          ctx.fillStyle = c.color;
          ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
          ctx.restore();
        }
      }

      ctx.restore();
    }

    _renderAnimatedHomeScenery(ctx) {
      const grad = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
      grad.addColorStop(0, '#0ea5e9');
      grad.addColorStop(0.55, '#1d4ed8');
      grad.addColorStop(1, '#0f172a');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

      // Sun glow
      const sun = ctx.createRadialGradient(890, 120, 15, 890, 120, 170);
      sun.addColorStop(0, 'rgba(254, 240, 138, 0.9)');
      sun.addColorStop(0.4, 'rgba(251, 191, 36, 0.3)');
      sun.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = sun;
      ctx.beginPath(); ctx.arc(890, 120, 170, 0, Math.PI * 2); ctx.fill();

      // Drifting clouds
      for (const cl of this.bgClouds) {
        this._drawCloud(ctx, cl.x, cl.y, cl.scale);
      }

      // Flowing wind ribbons
      for (const rb of this.bgRibbons) {
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.25)';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(rb.x, rb.y);
        ctx.quadraticCurveTo(
          rb.x + rb.len * 0.5,
          rb.y + Math.sin(this.bgTime * 2.5 + rb.x * 0.02) * 10,
          rb.x + rb.len,
          rb.y
        );
        ctx.stroke();
      }

      // Rolling colourful hills
      ctx.fillStyle = '#15803d';
      ctx.beginPath();
      ctx.moveTo(0, 480);
      ctx.quadraticCurveTo(280, 400, 580, 470);
      ctx.quadraticCurveTo(880, 530, LOGICAL_W, 440);
      ctx.lineTo(LOGICAL_W, LOGICAL_H);
      ctx.lineTo(0, LOGICAL_H);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#166534';
      ctx.beginPath();
      ctx.moveTo(0, 520);
      ctx.quadraticCurveTo(360, 465, 720, 530);
      ctx.quadraticCurveTo(960, 560, LOGICAL_W, 500);
      ctx.lineTo(LOGICAL_W, LOGICAL_H);
      ctx.lineTo(0, LOGICAL_H);
      ctx.closePath();
      ctx.fill();

      // Decorative spinning windmills on hills
      this._drawScenicWindmill(ctx, 185, 445, 1.15, this.bgTime * 1.9);
      this._drawScenicWindmill(ctx, 920, 455, 1.25, this.bgTime * 1.55);
      this._drawScenicWindmill(ctx, 1020, 495, 0.85, this.bgTime * 2.3);
    }

    _drawCloud(ctx, x, y, s) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.beginPath();
      ctx.arc(0, 0, 28, 0, Math.PI * 2);
      ctx.arc(28, -8, 34, 0, Math.PI * 2);
      ctx.arc(60, 0, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    _drawScenicWindmill(ctx, x, y, scale, rot) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);

      // Tower
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-22, 110);
      ctx.lineTo(-12, 0);
      ctx.lineTo(12, 0);
      ctx.lineTo(22, 110);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Roof cap
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(0, 0, 16, Math.PI, 0);
      ctx.fill();
      ctx.stroke();

      // Rotor sprite
      ctx.rotate(rot);
      ctx.drawImage(this.sprites.rotorNormal, -52, -52, 104, 104);
      ctx.restore();
    }

    _renderLevel(ctx, st) {
      const theme = THEMES[st.def.theme] || THEMES.meadow;

      // Sky gradient
      const sky = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
      sky.addColorStop(0, theme.top);
      sky.addColorStop(0.65, theme.mid);
      sky.addColorStop(1, theme.bot);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

      // Subtle puzzle grid
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      for (let x = 40; x < LOGICAL_W; x += 40) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, LOGICAL_H); ctx.stroke();
      }
      for (let y = 40; y < LOGICAL_H; y += 40) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(LOGICAL_W, y); ctx.stroke();
      }

      // Background silhouettes
      ctx.fillStyle = theme.hill1;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.moveTo(0, 540);
      ctx.quadraticCurveTo(320, 470, 660, 545);
      ctx.quadraticCurveTo(920, 585, LOGICAL_W, 515);
      ctx.lineTo(LOGICAL_W, LOGICAL_H);
      ctx.lineTo(0, LOGICAL_H);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;

      // Tutorial Callouts (Level 1)
      if (st.def.tutorials) {
        ctx.font = '700 13px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        for (const tut of st.def.tutorials) {
          const tw = ctx.measureText(tut.text).width + 20;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
          ctx.strokeStyle = 'rgba(125, 211, 252, 0.5)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.roundRect(tut.x - tw / 2, tut.y - 14, tw, 26, 9);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#e0f2fe';
          ctx.fillText(tut.text, tut.x, tut.y + 4);
        }
      }

      // 1. Maze Walls
      for (const wall of st.walls) {
        this._drawWall(ctx, wall);
      }

      // 2. Moving Drone Tracks
      for (const d of st.movingObstacles) {
        ctx.save();
        ctx.strokeStyle = 'rgba(192, 132, 252, 0.35)';
        ctx.setLineDash([6, 6]);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(d.x1, d.y1);
        ctx.lineTo(d.x2, d.y2);
        ctx.stroke();
        ctx.restore();
      }

      // 3. Aim Guide Lines for Hovered / Selected Windmill
      for (const wm of st.windmills) {
        if (wm.id === this.hoveredWindmillId || wm.id === this.selectedWindmillId) {
          this._drawWindmillGuide(ctx, wm);
        }
      }

      // 4. Bonus Stars
      for (const star of st.stars) {
        if (star.collected) continue;
        const by = star.y + Math.sin(star.bob) * 4;
        ctx.save();
        ctx.shadowColor = '#fde047';
        ctx.shadowBlur = 12;
        ctx.drawImage(this.sprites.star, star.x - 20, by - 20);
        ctx.restore();
      }

      // 5. Timed Hazard Gates
      for (const tg of st.timedHazards) {
        this._drawTimedHazard(ctx, tg);
      }

      // 6. Static Hazards
      for (const hz of st.hazards) {
        const scale = 1 + Math.sin(hz.pulse) * 0.05;
        ctx.save();
        ctx.translate(hz.x, hz.y);
        ctx.scale(scale, scale);
        ctx.drawImage(this.sprites.hazard, -32, -32);
        ctx.restore();
      }

      // 7. Moving Obstacles (Drones)
      for (const d of st.movingObstacles) {
        ctx.drawImage(this.sprites.drone, d.x - 32, d.y - 32);
      }

      // 8. Wind Packets
      for (const p of st.packets) {
        const sp = p.split ? this.sprites.windPacketSplit : this.sprites.windPacket;
        ctx.drawImage(sp, p.x - 13, p.y - 13);
      }

      // 9. Machines
      const nextOrder = this._getNextRequiredOrder(st);
      for (const m of st.machines) {
        this._drawMachine(ctx, m, nextOrder);
      }

      // 10. Wind Emitters
      for (const em of st.emitters) {
        this._drawEmitter(ctx, em);
      }

      // 11. Windmills
      for (const wm of st.windmills) {
        this._drawWindmill(ctx, wm);
      }

      // 12. Particles
      for (const pt of st.particles) {
        ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 13. Floating Popups
      ctx.font = '800 15px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      for (const pp of st.popups) {
        ctx.globalAlpha = Math.min(1, pp.life);
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillText(pp.text, pp.x + 1, pp.y + 1);
        ctx.fillStyle = pp.color;
        ctx.fillText(pp.text, pp.x, pp.y);
      }
      ctx.globalAlpha = 1;
    }

    _drawWall(ctx, wall) {
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.roundRect(wall.x + 4, wall.y + 5, wall.w, wall.h, 8);
      ctx.fill();

      const grad = ctx.createLinearGradient(wall.x, wall.y, wall.x + wall.w, wall.y + wall.h);
      grad.addColorStop(0, '#64748b');
      grad.addColorStop(1, '#334155');
      ctx.fillStyle = grad;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(wall.x, wall.y, wall.w, wall.h, 8);
      ctx.fill();
      ctx.stroke();

      // Decorative brick seams
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.4)';
      ctx.lineWidth = 1.5;
      for (let yy = wall.y + 22; yy < wall.y + wall.h - 6; yy += 22) {
        ctx.beginPath();
        ctx.moveTo(wall.x + 4, yy);
        ctx.lineTo(wall.x + wall.w - 4, yy);
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawWindmillGuide(ctx, wm) {
      const angles = wm.isSplitter
        ? [normalizeAngle(wm.angle - 45), normalizeAngle(wm.angle + 45)]
        : [wm.angle];
      ctx.save();
      ctx.strokeStyle = wm.isSplitter ? 'rgba(253, 224, 71, 0.35)' : 'rgba(125, 211, 252, 0.35)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 7]);
      for (const a of angles) {
        const rad = a * DEG_TO_RAD;
        ctx.beginPath();
        ctx.moveTo(wm.x + Math.cos(rad) * 34, wm.y + Math.sin(rad) * 34);
        ctx.lineTo(wm.x + Math.cos(rad) * 230, wm.y + Math.sin(rad) * 230);
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawTimedHazard(ctx, tg) {
      ctx.save();
      ctx.translate(tg.x, tg.y);

      // Outer countdown ring
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath(); ctx.arc(0, 0, 31, 0, Math.PI * 2); ctx.stroke();

      ctx.strokeStyle = tg.isDanger ? '#f43f5e' : '#4ade80';
      ctx.beginPath();
      ctx.arc(0, 0, 31, -Math.PI / 2, -Math.PI / 2 + (1 - tg.progress) * Math.PI * 2);
      ctx.stroke();

      if (tg.isDanger) {
        const g = ctx.createRadialGradient(0, 0, 3, 0, 0, 26);
        g.addColorStop(0, '#ffe4e6');
        g.addColorStop(0.5, '#f43f5e');
        g.addColorStop(1, 'rgba(136,19,55,0.3)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(0, 0, 26, 0, Math.PI * 2); ctx.fill();

        ctx.fillStyle = '#fff';
        ctx.font = '800 10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('ZAP', 0, 4);
      } else {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.22)';
        ctx.strokeStyle = '#86efac';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, 22, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

        ctx.fillStyle = '#bbf7d0';
        ctx.font = '800 10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('PASS', 0, 4);
      }
      ctx.restore();
    }

    _drawMachine(ctx, m, nextOrder) {
      ctx.save();
      ctx.translate(m.x, m.y);

      if (m.errorFlash > 0) {
        ctx.fillStyle = `rgba(244, 63, 94, ${m.errorFlash * 0.6})`;
        ctx.beginPath(); ctx.arc(0, 0, 42, 0, Math.PI * 2); ctx.fill();
      } else if (m.powered) {
        ctx.shadowColor = '#4ade80';
        ctx.shadowBlur = 18;
      }

      const sprite = m.powered ? this.sprites.machinePowered : this.sprites.machineIdle;
      ctx.drawImage(sprite, -38, -38);
      ctx.shadowBlur = 0;

      // Rotating gear indicator inside machine
      ctx.save();
      ctx.rotate(m.gearAngle);
      ctx.strokeStyle = m.powered ? '#fef08a' : '#94a3b8';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 4; i++) {
        ctx.rotate(Math.PI / 2);
        ctx.beginPath(); ctx.moveTo(11, 0); ctx.lineTo(19, 0); ctx.stroke();
      }
      ctx.restore();

      // Label / Sequence badge above machine
      const isNext = m.order !== null && m.order === nextOrder;
      ctx.fillStyle = m.powered ? '#22c55e' : isNext ? '#0ea5e9' : '#334155';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(24, -24, 12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '800 12px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(m.label, 24, -20);

      // Charge progress bar below machine
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.beginPath(); ctx.roundRect(-28, 34, 56, 10, 5); ctx.fill();
      if (m.charge > 0) {
        ctx.fillStyle = m.powered ? '#4ade80' : '#38bdf8';
        ctx.beginPath(); ctx.roundRect(-26, 36, (52 * m.charge) / 100, 6, 3); ctx.fill();
      }
      ctx.restore();
    }

    _drawEmitter(ctx, em) {
      ctx.save();
      ctx.translate(em.x, em.y);

      if (em.rotating) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.arc(0, 0, 35, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.save();
      ctx.rotate(em.currentAngle * DEG_TO_RAD);
      ctx.drawImage(this.sprites.emitterNozzle, -22, -22);
      ctx.restore();

      ctx.drawImage(this.sprites.emitterBase, -36, -36);

      if (em.rotating) {
        ctx.fillStyle = '#e0f2fe';
        ctx.font = '800 10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('AUTO', 0, 43);
      }
      ctx.restore();
    }

    _drawWindmill(ctx, wm) {
      ctx.save();
      ctx.translate(wm.x, wm.y);

      const isSelected = wm.id === this.selectedWindmillId;
      const isHovered = wm.id === this.hoveredWindmillId;

      if (isHovered || isSelected) {
        ctx.strokeStyle = isHovered ? '#ffffff' : 'rgba(125, 211, 252, 0.7)';
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(0, 0, 34, 0, Math.PI * 2); ctx.stroke();
      }

      // Directional Outlet Arrow Nozzle(s)
      const outletAngles = wm.isSplitter
        ? [wm.displayAngle - 45, wm.displayAngle + 45]
        : [wm.displayAngle];

      for (const ang of outletAngles) {
        ctx.save();
        ctx.rotate(ang * DEG_TO_RAD);
        ctx.fillStyle = wm.isSplitter ? '#fbbf24' : '#38bdf8';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(22, -7);
        ctx.lineTo(39, 0);
        ctx.lineTo(22, 7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Base sprite
      ctx.drawImage(
        wm.isSplitter ? this.sprites.windmillBaseSplitter : this.sprites.windmillBaseNormal,
        -36, -36
      );

      // Spinning Rotor sprite
      ctx.save();
      ctx.rotate(wm.rotorAngle);
      ctx.drawImage(
        wm.isSplitter ? this.sprites.rotorSplitter : this.sprites.rotorNormal,
        -38, -38
      );
      ctx.restore();

      ctx.restore();
    }
  }

  // Boot the game
  window.addEventListener('DOMContentLoaded', () => {
    new WindmillGame();
  });
})();
