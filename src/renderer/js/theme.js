/**
 * 主题与字号：跟随系统外观，也可手动切换；偏好持久化到主进程。
 * 切换只改 <html> 上的 data 属性，CSS 变量做平滑过渡，无闪烁。
 */

const root = document.documentElement;
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function createTheme({ buttonEl, fontButtons, api }) {
  let mode = 'system';
  let font = 'comfort';

  function apply() {
    const dark = mode === 'dark' || (mode === 'system' && media.matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.font = font;
    buttonEl.setAttribute('aria-label', dark ? '切换到浅色主题' : '切换到深色主题');
    buttonEl.setAttribute('title', dark ? '切换到浅色主题' : '切换到深色主题');
    fontButtons.forEach((item) => {
      item.setAttribute('aria-pressed', String(item.dataset.font === font));
    });
  }

  async function persist(patch) {
    try {
      const prefs = await api.setPrefs(patch);
      mode = prefs.theme;
      font = prefs.font;
    } catch {
      // 持久化失败不影响本次会话内的切换效果。
    }
    apply();
  }

  return {
    async init() {
      try {
        const prefs = await api.getPrefs();
        mode = prefs.theme;
        font = prefs.font;
      } catch {
        apply();
        return;
      }
      apply();
    },

    /** 手动切换：在当前呈现状态的基础上翻转，并离开「跟随系统」。 */
    toggle() {
      const dark = root.dataset.theme === 'dark';
      mode = dark ? 'light' : 'dark';
      apply();
      persist({ theme: mode });
    },

    setFont(next) {
      if (next === font) return;
      font = next;
      apply();
      persist({ font });
    },

    /** 系统外观变化：只有「跟随系统」时才跟随。 */
    onSystemChange() {
      if (mode === 'system') apply();
    },

    getMode: () => mode,
    getFont: () => font,
  };
}
