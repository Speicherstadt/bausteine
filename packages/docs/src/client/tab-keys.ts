/** Welcher Tab nach dieser Taste gewählt ist (WAI-ARIA, Muster „Tabs“) */
export const nextTab = (key: string, current: number, count: number): number | undefined =>
  ({
    ArrowLeft: (current - 1 + count) % count,
    ArrowRight: (current + 1) % count,
    Home: 0,
    End: count - 1,
  })[key];
