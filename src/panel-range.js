export function setPanelRange(range, value) {
  range.value = value;
  const fraction = (range.valueAsNumber - Number(range.min)) / (Number(range.max) - Number(range.min));
  range.style.setProperty('--range-progress', `${fraction * 100}%`);
}
