// Analytics are disabled in this self-hosted build: no events leave the
// browser. The export is kept so call sites stay unchanged.
export const trackEvent = (
  _category: string,
  _action: string,
  _label?: string,
  _value?: number,
) => {};
