// Both the proposal schema and the host input controller use these device limits.
export const shortcuts = {
  Enter: ['ret'], Tab: ['tab'], Escape: ['esc'], Backspace: ['backspace'], 'Control+a': ['ctrl', 'a'],
};
export const maxTextLength = 160;
export const maxScroll = 700;
export const minWaitMs = 100;
export const maxWaitMs = 3000;
export const scrollTicks = dy => Math.ceil(Math.abs(dy) / 120);
