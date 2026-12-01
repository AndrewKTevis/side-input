const originalDefault = ['#ef655b', '#4f68e8', '#243246'];
const originalWriting = ['#22282d', '#294f9b', '#ae372b', '#276748'];
const yellow = '#f0bd36', green = '#2b824e', white = '#ffffff';

export const defaultDrawingColors = [...originalDefault, yellow, green, white];
export const writingSampleColors = [...originalWriting, yellow, white];

export function drawingColors(colors = defaultDrawingColors) {
  const matches = preset => colors.length === preset.length && preset.every((color, index) => colors[index] === color);
  // Upgrade the old built-in palettes in already open tasks without changing their drafts.
  if (matches(originalDefault)) return defaultDrawingColors;
  if (matches(originalWriting)) return writingSampleColors;
  return colors;
}
