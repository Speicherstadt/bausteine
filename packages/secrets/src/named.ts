/** The system's error for an open file does not say which file it is, so the path is put in front; `wayOut` is what the error leaves to say */
export const named = (file: string, error: unknown, wayOut = ""): Error => {
  const { code, message } = error as NodeJS.ErrnoException;
  return Object.assign(new Error(`${file}: ${message}${wayOut}`, { cause: error }), { code });
};
