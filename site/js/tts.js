// Web Speech API Audiobook (TTS) Controller

export class TtsController {
  constructor({ reader, onNeedNextChapter, onToast }) {
    this.reader = reader;
    this.onNeedNextChapter = onNeedNextChapter;
    this.onToast = onToast;

    this.active = false;
    this.paused = false;
    this.paragraphIndex = 0;
    this.rate = 1.0;
    this.voice = null;

    this.bar = document.getElementById('tts-bar');
    this.statusEl = document.getElementById('tts-status-text');
    this.toggleBtn = document.getElementById('tts-toggle');
    this.rateSelect = document.getElementById('tts-rate');

    this.initVoices();
    this.bindUI();
  }

  get supported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  initVoices() {
    if (!this.supported) return;
    const pickVoice = () => {
      const voices = window.speechSynthesis.getVoices();
      this.voice =
        voices.find((v) => /zh-CN/i.test(v.lang) && /Natural|Xiaoxiao|Yunxi|Google|Tingting/i.test(v.name)) ||
        voices.find((v) => /zh/i.test(v.lang)) ||
        voices[0] ||
        null;
    };
    pickVoice();
    window.speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
  }

  bindUI() {
    document.getElementById('tts-toggle')?.addEventListener('click', () => this.togglePause());
    document.getElementById('tts-prev')?.addEventListener('click', () => this.jump(-1));
    document.getElementById('tts-next')?.addEventListener('click', () => this.jump(1));
    document.getElementById('tts-stop')?.addEventListener('click', () => this.stop());
    this.rateSelect?.addEventListener('change', () => {
      this.rate = Number(this.rateSelect.value) || 1;
      if (this.active && !this.paused) {
        this.speakCurrent();
      }
    });
  }

  start(startParagraphIndex = null) {
    if (!this.supported) {
      this.onToast?.('当前浏览器不支持语音朗读（Web Speech API）');
      return;
    }
    const ch = this.reader.currentChapter;
    if (!ch || !ch.paragraphs.length) return;

    this.active = true;
    this.paused = false;
    if (startParagraphIndex !== null) {
      this.paragraphIndex = Math.max(0, Math.min(startParagraphIndex, ch.paragraphs.length - 1));
    } else {
      const pos = this.reader.mode === 'paginated'
        ? { paragraphIndex: this.reader.measurePaginatedParagraph() }
        : this.reader.measureScrollParagraph();
      this.paragraphIndex = pos.paragraphIndex;
    }

    this.bar.hidden = false;
    this.updateUI();
    this.speakCurrent();
  }

  speakCurrent() {
    if (!this.active) return;
    const ch = this.reader.currentChapter;
    if (!ch) return;

    if (this.paragraphIndex >= ch.paragraphs.length) {
      // Auto-advance to next chapter
      this.onNeedNextChapter?.().then((loaded) => {
        if (loaded && this.active) {
          this.paragraphIndex = 0;
          this.speakCurrent();
        } else {
          this.stop();
        }
      });
      return;
    }

    window.speechSynthesis.cancel();
    const text = ch.paragraphs[this.paragraphIndex];
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'zh-CN';
    utter.rate = this.rate;
    if (this.voice) utter.voice = this.voice;

    this.reader.highlightTtsParagraph(this.paragraphIndex);
    this.updateUI();

    utter.onend = () => {
      if (!this.active || this.paused) return;
      this.paragraphIndex++;
      this.speakCurrent();
    };

    utter.onerror = (e) => {
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      this.paused = true;
      this.updateUI();
    };

    window.speechSynthesis.speak(utter);
  }

  togglePause() {
    if (!this.active) return;
    if (this.paused) {
      this.paused = false;
      this.speakCurrent();
    } else {
      this.paused = true;
      window.speechSynthesis.cancel();
      this.updateUI();
    }
  }

  jump(delta) {
    if (!this.active || !this.reader.currentChapter) return;
    const maxIdx = this.reader.currentChapter.paragraphs.length - 1;
    this.paragraphIndex = Math.max(0, Math.min(maxIdx, this.paragraphIndex + delta));
    this.paused = false;
    this.speakCurrent();
  }

  stop() {
    this.active = false;
    this.paused = false;
    if (this.supported) window.speechSynthesis.cancel();
    this.bar.hidden = true;
    this.reader.highlightTtsParagraph(null);
  }

  updateUI() {
    const total = this.reader.currentChapter?.paragraphs.length || 0;
    this.statusEl.textContent = this.paused
      ? `已暂停 (${this.paragraphIndex + 1}/${total})`
      : `朗读中 ${this.paragraphIndex + 1}/${total}`;
    this.toggleBtn.textContent = this.paused ? '▶' : '⏸';
  }
}
