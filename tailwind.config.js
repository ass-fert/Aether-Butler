/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // 《碧蓝档案》记忆大厅主色：天空蓝 + 暖白
        halo: {
          50: '#EFF8FF',
          100: '#DBEEFF',
          200: '#BFE2FF',
          300: '#93D0FF',
          400: '#60B6FF',
          500: '#3B9BFA',
          600: '#1F7BE8',
          700: '#1A63C0',
          800: '#1B529B',
          900: '#1B477A',
        },
        ink: {
          DEFAULT: '#1B2A41',
          soft: '#42566F',
          faint: '#7E90A6',
        },
        sakura: '#FFB7C5',
        cream: '#FFF9F0',
        surface: 'var(--ui-surface)',
        'surface-strong': 'var(--ui-surface-strong)',
        'surface-muted': 'var(--ui-surface-muted)',
        border: 'var(--ui-border)',
        main: 'var(--ui-text-main)',
        muted: 'var(--ui-text-muted)',
        accent: 'var(--ui-accent)',
        'accent-contrast': 'var(--ui-accent-contrast)',
        success: 'var(--ui-success)',
        warning: 'var(--ui-warning)',
        danger: 'var(--ui-danger)',
      },
      fontFamily: {
        sans: ['"Noto Sans SC"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'],
        display: ['"Noto Serif SC"', 'Georgia', 'serif'],
      },
      boxShadow: {
        glass: '0 8px 32px rgba(27, 42, 65, 0.12)',
        card: '0 2px 12px rgba(27, 42, 65, 0.08)',
        halo: '0 0 24px rgba(96, 182, 255, 0.45)',
        panel: 'var(--ui-shadow-panel)',
        float: 'var(--ui-shadow-float)',
        modal: 'var(--ui-shadow-modal)',
      },
      backdropBlur: {
        xs: '2px',
        glass: '14px',
        light: 'var(--ui-blur-light)',
        strong: 'var(--ui-blur-strong)',
      },
      borderRadius: {
        hall: '22px',
        'ui-sm': 'var(--ui-radius-sm)',
        'ui-md': 'var(--ui-radius-md)',
        'ui-lg': 'var(--ui-radius-lg)',
        'ui-xl': 'var(--ui-radius-xl)',
        'ui-pill': 'var(--ui-radius-pill)',
      },
      fontSize: {
        caption: ['var(--ui-font-caption)', '18px'],
        body: ['var(--ui-font-body)', '22px'],
        title: ['var(--ui-font-title)', '24px'],
        heading: ['var(--ui-font-heading)', '28px'],
        display: ['var(--ui-font-display)', '36px'],
      },
      keyframes: {
        breathe: {
          '0%, 100%': { opacity: '0.85', transform: 'scale(1)' },
          '50%': { opacity: '1', transform: 'scale(1.015)' },
        },
        floaty: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-6px)' },
        },
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        breathe: 'breathe 4.5s ease-in-out infinite',
        floaty: 'floaty 5s ease-in-out infinite',
        'fade-up': 'fadeUp 0.28s ease-out both',
      },
    },
  },
  plugins: [],
}
